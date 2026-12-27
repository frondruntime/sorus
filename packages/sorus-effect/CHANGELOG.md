# Changelog

## [1.0.0-beta.4](https://github.com/frondruntime/sorus/compare/sorus-effect-v1.0.0-beta.3...sorus-effect-v1.0.0-beta.4) (2026-12-27)


### Miscellaneous Chores

* **sorus-effect:** Synchronize sorus versions


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/sorus bumped to 1.0.0-beta.4
    * @frondruntime/sorus-core bumped to 1.0.0-beta.4
  * peerDependencies
    * @frondruntime/sorus bumped from 1.0.0-beta.3 to 1.0.0-beta.4

## [1.0.0-beta.3](https://github.com/frondruntime/sorus/compare/sorus-effect-v1.0.0-beta.2...sorus-effect-v1.0.0-beta.3) (2026-12-27)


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
    * @frondruntime/sorus-core bumped to 1.0.0-beta.3
  * peerDependencies
    * @frondruntime/sorus bumped from 1.0.0-beta.2 to 1.0.0-beta.3

## [1.0.0-beta.2](https://github.com/frondruntime/sorus/compare/sorus-effect-v1.0.0-beta.1...sorus-effect-v1.0.0-beta.2) (2026-12-26)


### Documentation

* install with [@next](https://github.com/next) in the READMEs of sorus, sorus-core, sorus-react, and sorus-effect ([#54](https://github.com/frondruntime/sorus/issues/54)) ([5480d8d](https://github.com/frondruntime/sorus/commit/5480d8d028a3ddb0b26b51dae15723ef2e5d6266))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/sorus bumped to 1.0.0-beta.2
    * @frondruntime/sorus-core bumped to 1.0.0-beta.2
  * peerDependencies
    * @frondruntime/sorus bumped from 1.0.0-beta.1 to 1.0.0-beta.2

## [1.0.0-beta.1](https://github.com/frondruntime/sorus/compare/sorus-effect-v1.0.0-beta.0...sorus-effect-v1.0.0-beta.1) (2026-12-22)


### Bug Fixes

* **sorus:** release views with their collections ([af82f1b](https://github.com/frondruntime/sorus/commit/af82f1b8821ad29ed3855345d776ea402d428693))
* **sorus:** remove row listener if view registration fails ([af82f1b](https://github.com/frondruntime/sorus/commit/af82f1b8821ad29ed3855345d776ea402d428693))


### Performance Improvements

* **sorus:** store view weak references directly ([af82f1b](https://github.com/frondruntime/sorus/commit/af82f1b8821ad29ed3855345d776ea402d428693))


### Documentation

* say FormInvalidError may hold no issue after reject ([af82f1b](https://github.com/frondruntime/sorus/commit/af82f1b8821ad29ed3855345d776ea402d428693))
* **sorus-effect:** state how context fields are compared in restore, rows and snapshots ([af82f1b](https://github.com/frondruntime/sorus/commit/af82f1b8821ad29ed3855345d776ea402d428693))
* **sorus-form:** a form redacts nothing; a secret field decodes to Redacted ([af82f1b](https://github.com/frondruntime/sorus/commit/af82f1b8821ad29ed3855345d776ea402d428693))
* **sorus-form:** say how a submit ends and when it counts a reject ([af82f1b](https://github.com/frondruntime/sorus/commit/af82f1b8821ad29ed3855345d776ea402d428693))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/sorus bumped to 1.0.0-beta.1
    * @frondruntime/sorus-core bumped to 1.0.0-beta.1
  * peerDependencies
    * @frondruntime/sorus bumped from 1.0.0-beta.0 to 1.0.0-beta.1

## [1.0.0-beta.0](https://github.com/frondruntime/sorus/compare/sorus-effect-v0.4.1...sorus-effect-v1.0.0-beta.0) (2026-12-21)


### Features

* one 1.0.0-beta version line for every published package ([3cfc6c4](https://github.com/frondruntime/sorus/commit/3cfc6c4d80bfc046a19b372d1409d241458b3bd8))


### Bug Fixes

* **sorus-form:** distinct field ids for each form of one class ([3cfc6c4](https://github.com/frondruntime/sorus/commit/3cfc6c4d80bfc046a19b372d1409d241458b3bd8))
* **sorus:** throw when a write.modify recipe writes a class instance in place ([3cfc6c4](https://github.com/frondruntime/sorus/commit/3cfc6c4d80bfc046a19b372d1409d241458b3bd8))


### Performance Improvements

* **sorus:** reduce work in batched writes, graph updates and staged edits ([3cfc6c4](https://github.com/frondruntime/sorus/commit/3cfc6c4d80bfc046a19b372d1409d241458b3bd8))


### Documentation

* **sorus:** name the release the hooked box is measured against ([3cfc6c4](https://github.com/frondruntime/sorus/commit/3cfc6c4d80bfc046a19b372d1409d241458b3bd8))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/sorus bumped to 1.0.0-beta.0
    * @frondruntime/sorus-core bumped to 1.0.0-beta.0
  * peerDependencies
    * @frondruntime/sorus bumped from 0.4.1 to 1.0.0-beta.0

## [0.4.1](https://github.com/frondruntime/sorus/compare/sorus-effect-v0.4.0...sorus-effect-v0.4.1) (2026-12-14)


### Miscellaneous Chores

* **sorus-effect:** Synchronize sorus versions


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/sorus bumped to 0.4.1
    * @frondruntime/sorus-core bumped to 0.4.1
  * peerDependencies
    * @frondruntime/sorus bumped from 0.4.0 to 0.4.1

## [0.4.0](https://github.com/frondruntime/sorus/compare/sorus-effect-v0.3.2...sorus-effect-v0.4.0) (2026-12-13)


### Performance Improvements

* **sorus-core:** faster graph walks and smaller cells, with cycle recovery fixes ([#37](https://github.com/frondruntime/sorus/issues/37)) ([41817a9](https://github.com/frondruntime/sorus/commit/41817a997ed918e2a87bd9681313cd0bb56c2ca6))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/sorus bumped to 0.4.0
    * @frondruntime/sorus-core bumped to 0.4.0
  * peerDependencies
    * @frondruntime/sorus bumped from 0.3.2 to 0.4.0

## [0.3.2](https://github.com/frondruntime/sorus/compare/sorus-effect-v0.3.1...sorus-effect-v0.3.2) (2026-12-09)


### Documentation

* **sorus:** point agents at the TypeScript source each package ships ([#34](https://github.com/frondruntime/sorus/issues/34)) ([5bc3457](https://github.com/frondruntime/sorus/commit/5bc3457abfeb799a8c067e1908c98f7dbad71107))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/sorus bumped to 0.3.2
    * @frondruntime/sorus-core bumped to 0.3.2
  * peerDependencies
    * @frondruntime/sorus bumped from 0.3.1 to 0.3.2

## [0.3.1](https://github.com/frondruntime/sorus/compare/sorus-effect-v0.3.0...sorus-effect-v0.3.1) (2026-12-01)


### Documentation

* rebuild the package READMEs on the root README's summary ([#27](https://github.com/frondruntime/sorus/issues/27)) ([2566094](https://github.com/frondruntime/sorus/commit/25660941d755fca22df632cb267b4e06ded7e5e7))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/sorus bumped to 0.3.1
    * @frondruntime/sorus-core bumped to 0.3.1
  * peerDependencies
    * @frondruntime/sorus bumped from 0.3.0 to 0.3.1

## [0.3.0](https://github.com/frondruntime/sorus/compare/sorus-effect-v0.2.1...sorus-effect-v0.3.0) (2026-11-30)


### ⚠ BREAKING CHANGES

* Pinna is renamed Sorus. Install `@frondruntime/sorus`, `sorus-core`, `sorus-react`, and `sorus-effect`. `PinnaError`, `PinnaUsageError`, `isPinnaError`, `PinnaModel`, and the other `Pinna*` exports are `Sorus*`; error codes start with `sorus/`; the brand key is `sorusErrorKey` (`"~sorus/Error"`). No old name is re-exported.

### Code Refactoring

* rename Pinna to Sorus ([#25](https://github.com/frondruntime/sorus/issues/25)) ([ad3bcf7](https://github.com/frondruntime/sorus/commit/ad3bcf749235e16caf8d44e60115998a29c6287b))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/sorus bumped to 0.3.0
    * @frondruntime/sorus-core bumped to 0.3.0
  * peerDependencies
    * @frondruntime/sorus bumped from 0.2.1 to 0.3.0

## [0.2.1](https://github.com/frondruntime/pinna/compare/pinna-effect-v0.2.0...pinna-effect-v0.2.1) (2026-11-26)


### Bug Fixes

* typecheck the bench's Node worker against @types/node 24 and 26 ([#11](https://github.com/frondruntime/pinna/issues/11)) ([7525dd8](https://github.com/frondruntime/pinna/commit/7525dd869757af0d8367a4adc93613f11526badf))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/pinna bumped to 0.2.1
    * @frondruntime/pinna-core bumped to 0.2.1
  * peerDependencies
    * @frondruntime/pinna bumped from 0.2.0 to 0.2.1

## [0.2.0](https://github.com/frondruntime/pinna/compare/pinna-effect-v0.1.0...pinna-effect-v0.2.0) (2026-11-26)


### ⚠ BREAKING CHANGES

* the flat exports of 0.1 (`box`, `computed`, `update`, `schemaBox`, `watchScoped`, and the rest) are replaced by members of their type's module, and errors match by `_tag` or `code`, not by class or message.

### Features

* Pinna 0.2.0, every call on its type's module, and a rewritten core ([#8](https://github.com/frondruntime/pinna/issues/8)) ([3d88919](https://github.com/frondruntime/pinna/commit/3d8891932905534a85e18f5990f1a74ad4be93f3))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/pinna bumped to 0.2.0
    * @frondruntime/pinna-core bumped to 0.2.0
  * peerDependencies
    * @frondruntime/pinna bumped from 0.1.0 to 0.2.0

## [0.1.0](https://github.com/frondruntime/pinna/compare/pinna-effect-v0.0.1...pinna-effect-v0.1.0) (2026-11-21)


### ⚠ BREAKING CHANGES

* **pinna-effect:** watchScoped(select, effect) is watchScoped(realm, select, effect), and fromStream(stream, initial) is fromStream(realm, stream, initial); neither requires RealmService.

### Features

* **pinna-effect:** add withStage and StageConflict, and take the realm first in watchScoped and fromStream ([334b9c6](https://github.com/frondruntime/pinna/commit/334b9c6eadf2c8318067fbb84033246ac7b6b84c))
* **pinna-effect:** take the realm of changes from the observable, and re-export stages ([f34c631](https://github.com/frondruntime/pinna/commit/f34c6315d8e2793601797a7f28d54969af75c067))
* **pinna:** complete stages: reads and writes of everything, guarded recipes, child stages, conflicts ([83f51d9](https://github.com/frondruntime/pinna/commit/83f51d99487868f44976a382090aab60c0ad5429))
* **pinna:** name collections, and report what a stage wrote and read by name ([66ded55](https://github.com/frondruntime/pinna/commit/66ded553a6c8754d75f17962c187568815fc1d7e))


### Bug Fixes

* **effect:** await every released whileObserved run ([c04a7a1](https://github.com/frondruntime/pinna/commit/c04a7a1f00af6723aeb2e59bf88b8321ee1079b7))
* **effect:** build one decode schema per SchemaModel subclass ([dd63846](https://github.com/frondruntime/pinna/commit/dd63846daaff1bdfd4701410b64496f02d4fa70d))
* **effect:** catch synchronous throws from watch effects ([f56ccd2](https://github.com/frondruntime/pinna/commit/f56ccd2858e3cf101270d9ba73475572893d7a5b))
* **effect:** keep the element index in array rejection paths ([83b25e0](https://github.com/frondruntime/pinna/commit/83b25e0b27637d72ff66e01be2f9b8bc64b48001))
* **effect:** recheck array elements whose identity changed under Object.is ([38b9975](https://github.com/frondruntime/pinna/commit/38b997580e603cfb61de0eb118f8cfa72f4a1b07))
* **effect:** replace models from another realm in collections ([b3169d3](https://github.com/frondruntime/pinna/commit/b3169d32a448da7cd13b8befefbe2b1bef7ad5ce))
* **effect:** replace models that cannot merge across realms ([6aca81a](https://github.com/frondruntime/pinna/commit/6aca81ae82ff1a15adc2308e204846b621e6d149))
* **pinna-effect:** fail a CollectionField decode on an undefined row ([5fc0979](https://github.com/frondruntime/pinna/commit/5fc0979dfbe2dcfd2ff4282f89f83bc90bac58eb))
* **pinna-effect:** leave StageConflict out of a child withStage's error type ([3e49c80](https://github.com/frondruntime/pinna/commit/3e49c805c22cda1268262cbb35d15723d87754b6))
* **pinna-effect:** read both sides of a staged merge through the stage, and undo a caught merge failure ([53b6983](https://github.com/frondruntime/pinna/commit/53b6983a91c796276b6d68e03cb164b1b35b0b82))
* **pinna-effect:** refuse a conflicts option for a child withStage at the type level ([723595f](https://github.com/frondruntime/pinna/commit/723595febfce66b129325a935d7e485b90ab3707))
* **pinna:** follow main's update refusal and undefined rows through stages ([d7e6fe3](https://github.com/frondruntime/pinna/commit/d7e6fe330ab1e218e34eb45cff5e39c82a25767f))
* **pinna:** name a repeated key that has no string form ([9587188](https://github.com/frondruntime/pinna/commit/95871889056c6d3078edaa1b98082e84f0b0e4c7))
* **pinna:** prepare a root landing through its own read-only session ([4cf67b6](https://github.com/frondruntime/pinna/commit/4cf67b6a5ac1da71cbf4ae3573f0173bcb801545))
* **pinna:** reject undefined collection rows ([97aba23](https://github.com/frondruntime/pinna/commit/97aba23002630142cca585578829a1909f0a4c9b))
* **pinna:** replay a stage under the recipe guard and land its final values in one update ([997f80f](https://github.com/frondruntime/pinna/commit/997f80f6b7013e5be18034891d8e451ddd10777a))


### Dependencies

* The following workspace dependencies were updated
  * devDependencies
    * @frondruntime/pinna bumped to 0.1.0
    * @frondruntime/pinna-core bumped to 0.1.0
  * peerDependencies
    * @frondruntime/pinna bumped from 0.0.1 to 0.1.0
