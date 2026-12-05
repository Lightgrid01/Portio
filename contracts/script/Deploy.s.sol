// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {Portio} from "../src/Portio.sol";

/// forge script script/Deploy.s.sol --rpc-url https://rpc-test.qday.info --broadcast
/// Needs PRIVATE_KEY in the environment (never commit it) and tQDAY for gas.
contract Deploy is Script {
    address constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483; // Aevum testnet, 6 decimals

    function run() external returns (Portio vault) {
        require(block.chainid == 44005, "Not Aevum testnet");
        vm.startBroadcast(vm.envUint("PRIVATE_KEY"));
        vault = new Portio(TUSD8);
        vm.stopBroadcast();
        console.log("Portio deployed at", address(vault));
    }
}
