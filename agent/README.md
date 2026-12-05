# Portio demo agent

A small stand-in for an AI agent. It tries to pay people from its own wallet, and every payment goes
through the Portio contract, which approves it, holds it for the owner, or blocks it. A blocked payment
is still a real transaction with a hash. **Testnet only: use a wallet that holds nothing but test tokens.**

## Set up (once)

```sh
cd agent
python3 -m venv .venv && source .venv/bin/activate   # if venv is missing: sudo apt install -y python3-venv
pip install -r requirements.txt
cp .env.example .env && nano .env
```

Fill in `.env`:

| Variable | What it is |
| --- | --- |
| `AGENT_PRIVATE_KEY` | The agent's own key (made with `cast wallet new`). Needs a little tQDAY for gas. |
| `OWNER_ADDRESS` | The owner wallet's **public** address, the one that funded the agent in the app. |
| `PAYEE_ADDRESS` | A payee the owner allowed for this agent in the app's Limits screen. |

`.env` is git-ignored. Never commit it, and never put the owner's key here.

## Use

```sh
python portio_agent.py status            # limits, funded balance, gas
python portio_agent.py pay 0x... 0.5     # try one payment (amounts are tUSD8)
python portio_agent.py demo              # the live demo, pausing before each step
python portio_agent.py demo --yes        # same, without pauses
```

The demo runs four steps and prints a transaction link for each:

1. a small payment is **approved**,
2. a bigger one is **held**, and the agent waits while you approve it in the app,
3. a "prompt injection" tries to pay a stranger and is **blocked**,
4. spending past the daily cap is **blocked**.

Limits to use with 3 tUSD8 funded: daily cap `2`, ask-above `1`. The defaults (0.5, 1.5, 5, 0.75) then
produce exactly those four outcomes. Change them with `--small`, `--large`, `--injected`, `--overcap`.

## Tests

```sh
cd ../contracts && forge build && cd ../agent
python3 -m unittest discover -s tests -v
```

They start a local chain with `anvil`, deploy the real contract, and run the agent against it.
