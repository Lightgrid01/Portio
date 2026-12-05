# Notices

## Aevum Starter Kit

`packages/aevum/` (chain configuration and the chunked `eth_getLogs` helper), `tools/check-shanghai.mjs` and
the `anvil`, `fork` and `deal` recipes in the `Makefile` come from the
[Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit) by PQA Labs, MIT licensed (see [LICENSE](LICENSE)).
Unused parts of the kit were removed. Everything else in this repository is Portio, MIT licensed
(see [contracts/LICENSE](contracts/LICENSE)).

## Open-source dependencies

Installed from package registries, not copied into this repository.

| Project | Used for | License |
| --- | --- | --- |
| [forge-std](https://github.com/foundry-rs/forge-std) (via `forge install`) | contract tests and deploy script | MIT or Apache-2.0 |
| [viem](https://viem.sh) | chain access in the SDK and app | MIT |
| [Next.js](https://nextjs.org) and [React](https://react.dev) | the web app | MIT |
| [web3.py](https://github.com/ethereum/web3.py) | the demo agent | MIT |
| Vitest, jsdom, Testing Library, TypeScript | tests and type checking (development only) | MIT |
