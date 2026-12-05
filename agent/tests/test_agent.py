"""Tests the demo agent against a real local chain (anvil) with the real Portio contract.

Needs Foundry's `anvil` on PATH and `forge build` run in /contracts. No network or funds.
"""
import contextlib
import io
import json
import subprocess
import sys
import threading
import time
import unittest
from pathlib import Path

from web3 import Web3

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import portio_agent as pa  # noqa: E402

PORT = 8602
RPC = f"http://127.0.0.1:{PORT}"
OUT = Path(__file__).resolve().parents[2] / "contracts" / "out"
AGENT_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"  # anvil #1, a public dev key


def artifact(path: str) -> dict:
    return json.loads((OUT / path).read_text())


class AgentTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.anvil = subprocess.Popen(
            ["anvil", "--port", str(PORT), "--chain-id", "44005", "--hardfork", "shanghai", "--silent"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        cls.w3 = Web3(Web3.HTTPProvider(RPC))
        for _ in range(60):
            if cls.w3.is_connected():
                break
            time.sleep(0.1)
        else:
            raise RuntimeError("anvil did not start (install Foundry, then run `forge build` in /contracts)")
        cls.owner, cls.agent_addr, cls.payee = cls.w3.eth.accounts[0], cls.w3.eth.accounts[1], cls.w3.eth.accounts[5]

    @classmethod
    def tearDownClass(cls):
        cls.anvil.terminate()

    def deploy(self, abi_path: str, *args) -> object:
        art = artifact(abi_path)
        factory = self.w3.eth.contract(abi=art["abi"], bytecode=art["bytecode"]["object"])
        receipt = self.w3.eth.wait_for_transaction_receipt(factory.constructor(*args).transact({"from": self.owner}))
        return self.w3.eth.contract(address=receipt["contractAddress"], abi=art["abi"])

    def setUp(self):
        """A fresh contract per test: cap 2, asks above 1, funded 3, one allowed payee, like the live demo."""
        self.token = self.deploy("Portio.t.sol/MockUSD.json")
        self.portio = self.deploy("Portio.sol/Portio.json", self.token.address)
        send = lambda fn: self.w3.eth.wait_for_transaction_receipt(fn.transact({"from": self.owner}))
        send(self.token.functions.mint(self.owner, pa.tusd("100")))
        send(self.token.functions.approve(self.portio.address, 2**255))
        send(self.portio.functions.setPolicy(self.agent_addr, pa.tusd("2"), pa.tusd("1"), int(time.time()) + 7 * 86400))
        send(self.portio.functions.setPayee(self.agent_addr, self.payee, True))
        send(self.portio.functions.fund(self.agent_addr, pa.tusd("3")))
        self.send = send
        self.agent = pa.Agent(pa.AgentConfig(AGENT_KEY, self.owner, self.payee, RPC, self.portio.address))

    def test_amount_parsing(self):
        self.assertEqual(pa.tusd("1.5"), 1_500_000)
        self.assertEqual(pa.fmt(1_500_000), "1.5")
        self.assertEqual(pa.fmt(2_000_000), "2")
        for bad in ("0", "-1", "1.1234567", "abc", ""):
            with self.assertRaises(pa.AgentError, msg=bad):
                pa.tusd(bad)

    def test_status_reads_the_owners_limits(self):
        s = self.agent.status()
        self.assertEqual((s["daily_cap"], s["approve_above"], s["balance"], s["remaining"]),
                         (pa.tusd("2"), pa.tusd("1"), pa.tusd("3"), pa.tusd("2")))
        self.assertFalse(s["revoked"])

    def test_small_payment_is_approved_and_paid(self):
        d = self.agent.pay(self.payee, pa.tusd("0.5"))
        self.assertEqual((d.status, d.reason), ("Approved", "None"))
        self.assertEqual(self.token.functions.balanceOf(self.payee).call(), pa.tusd("0.5"))

    def test_large_payment_is_held_until_the_owner_approves(self):
        held = self.agent.pay(self.payee, pa.tusd("1.5"))
        self.assertEqual(held.status, "Held")
        self.assertEqual(self.token.functions.balanceOf(self.payee).call(), 0)
        threading.Timer(0.6, lambda: self.send(self.portio.functions.approveHeld(held.id))).start()
        final = self.agent.wait_for_owner(held, timeout=20, poll=0.2)
        self.assertIsNotNone(final)
        self.assertEqual(final.status, "Approved")
        self.assertNotEqual(final.tx_hash, held.tx_hash)
        self.assertEqual(self.token.functions.balanceOf(self.payee).call(), pa.tusd("1.5"))

    def test_rejected_payment_is_reported_as_rejected(self):
        held = self.agent.pay(self.payee, pa.tusd("1.5"))
        threading.Timer(0.5, lambda: self.send(self.portio.functions.rejectHeld(held.id))).start()
        self.assertEqual(self.agent.wait_for_owner(held, timeout=20, poll=0.2).status, "Rejected")

    def test_stranger_is_blocked_with_a_transaction_and_nothing_moves(self):
        stranger = "0x000000000000000000000000000000000000dEaD"
        d = self.agent.pay(stranger, pa.tusd("5"))
        self.assertEqual((d.status, d.reason), ("Blocked", "NotAllowlisted"))
        self.assertTrue(d.tx_hash.startswith("0x") and len(d.tx_hash) == 66)  # a real, checkable transaction
        self.assertEqual(self.token.functions.balanceOf(stranger).call(), 0)

    def test_payment_past_the_daily_cap_is_blocked(self):
        self.assertEqual(self.agent.pay(self.payee, pa.tusd("1")).status, "Approved")
        self.assertEqual(self.agent.pay(self.payee, pa.tusd("1")).status, "Approved")
        d = self.agent.pay(self.payee, pa.tusd("0.5"))
        self.assertEqual((d.status, d.reason), ("Blocked", "CapExceeded"))

    def test_switched_off_agent_is_blocked(self):
        self.send(self.portio.functions.revoke(self.agent_addr))
        self.assertEqual(self.agent.pay(self.payee, pa.tusd("0.5")).reason, "Revoked")
        self.assertTrue(self.agent.status()["revoked"])

    def test_an_agent_with_no_gas_gets_a_clear_error(self):
        broke = pa.Agent(pa.AgentConfig("0x" + "11" * 32, self.owner, self.payee, RPC, self.portio.address))
        with self.assertRaises(pa.AgentError) as ctx:
            broke.pay(self.payee, pa.tusd("0.5"))
        self.assertIn("gas", str(ctx.exception).lower())

    def test_bad_address_is_rejected_before_anything_is_sent(self):
        with self.assertRaises(pa.AgentError):
            self.agent.pay("0x123", pa.tusd("1"))

    def test_the_scripted_demo_shows_every_outcome(self):
        def approve_when_held():  # plays the owner clicking Approve in the app
            for _ in range(100):
                try:
                    if self.portio.functions.nextId().call() >= 2 and self.portio.functions.held(2).call()[4]:
                        self.send(self.portio.functions.approveHeld(2))
                        return
                except Exception:
                    pass
                time.sleep(0.2)

        threading.Thread(target=approve_when_held, daemon=True).start()
        out = io.StringIO()
        amounts = {"small": "0.5", "large": "1.5", "injected": "5", "overcap": "0.75"}
        with contextlib.redirect_stdout(out):
            code = pa.cmd_demo(self.agent, pause=False, amounts=amounts)
        text = out.getvalue()
        self.assertEqual(code, 0)
        for expected in ("[APPROVED]", "[HELD]", "payee isn't on the allowed list", "daily cap reached"):
            self.assertIn(expected, text)
        self.assertEqual(text.count("[APPROVED]"), 2)  # the small one, then the held one after the owner approves
        self.assertEqual(text.count("[BLOCKED]"), 2)   # the stranger, then the over-cap payment


if __name__ == "__main__":
    unittest.main(verbosity=2)
