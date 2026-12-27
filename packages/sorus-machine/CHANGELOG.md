# Changelog

## [1.0.0-beta.4](https://github.com/frondruntime/sorus/compare/sorus-machine-v1.0.0-beta.3...sorus-machine-v1.0.0-beta.4) (2026-12-27)


### Bug Fixes

* **sorus-machine:** no move compiles for a cell a condition chose between two handle cells; 1.0.0-beta.3 was tagged but never published to npm, and this release replaces it ([b3c03d1](https://github.com/frondruntime/sorus/commit/b3c03d1824ecfaa5ea6d5b6a86a0fef452ed6ace))


### Documentation

* **sorus:** name no stale peer range, scope inspect ids to one copy of sorus, and say when a rejected submit ends Failure ([b3c03d1](https://github.com/frondruntime/sorus/commit/b3c03d1824ecfaa5ea6d5b6a86a0fef452ed6ace))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/sorus bumped to 1.0.0-beta.4
  * peerDependencies
    * @frondruntime/sorus bumped from ^1.0.0-beta.3 to ^1.0.0-beta.4

## [1.0.0-beta.3](https://github.com/frondruntime/sorus/compare/sorus-machine-v1.0.0-beta.2...sorus-machine-v1.0.0-beta.3) (2026-12-27)


### ⚠ BREAKING CHANGES

* **sorus-form:** a reject inside run ends the submit Rejected with FormRejectedError; Invalid means run never ran
* **sorus-machine:** a move asks for exactly the commands its cell lists; Machine.handle's `to` names each state's commands and the `commands` field is removed

### Features

* **sorus-form:** a reject inside run ends the submit Rejected with FormRejectedError; Invalid means run never ran ([2b8eaa2](https://github.com/frondruntime/sorus/commit/2b8eaa22c70c923f2949099001e22c228e816d1e))
* **sorus-machine:** a move asks for exactly the commands its cell lists; Machine.handle's `to` names each state's commands and the `commands` field is removed ([2b8eaa2](https://github.com/frondruntime/sorus/commit/2b8eaa22c70c923f2949099001e22c228e816d1e))
* **sorus:** Source.inspect reports ids and dependencyIds ([2b8eaa2](https://github.com/frondruntime/sorus/commit/2b8eaa22c70c923f2949099001e22c228e816d1e))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/sorus bumped to 1.0.0-beta.3
  * peerDependencies
    * @frondruntime/sorus bumped from ^1.0.0-beta.2 to ^1.0.0-beta.3

## [1.0.0-beta.2](https://github.com/frondruntime/sorus/compare/sorus-machine-v1.0.0-beta.1...sorus-machine-v1.0.0-beta.2) (2026-12-26)


### Features

* **sorus-machine:** closed state machines on Sorus ([#52](https://github.com/frondruntime/sorus/issues/52)) ([4893390](https://github.com/frondruntime/sorus/commit/4893390b904347fa3931a49c7652084d6bbdadf6))
* **sorus-machine:** Machine.check reports unreachable, stuck, and waiting-forever states ([a10c547](https://github.com/frondruntime/sorus/commit/a10c54782f884d3bf40f22930a97741e57122402))


### Bug Fixes

* **sorus-machine:** a cleanup that fails while the runner detaches goes to the realm's onError, not onCrash ([a10c547](https://github.com/frondruntime/sorus/commit/a10c54782f884d3bf40f22930a97741e57122402))
* **sorus-machine:** an interruption while the runner stays attached, including an interrupt of a command's fiber from outside, reaches onCrash; only a detach sends nothing ([a10c547](https://github.com/frondruntime/sorus/commit/a10c54782f884d3bf40f22930a97741e57122402))


### Documentation

* **sorus-machine:** the table-shape rule and its Biome plugin on the machines page ([a10c547](https://github.com/frondruntime/sorus/commit/a10c54782f884d3bf40f22930a97741e57122402))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/sorus bumped to 1.0.0-beta.2
  * peerDependencies
    * @frondruntime/sorus bumped from ^1.0.0-beta.1 to ^1.0.0-beta.2
