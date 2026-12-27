# Changelog

## [1.0.0-beta.4](https://github.com/frondruntime/sorus/compare/sorus-form-v1.0.0-beta.3...sorus-form-v1.0.0-beta.4) (2026-12-27)


### Miscellaneous Chores

* **sorus-form:** Synchronize sorus versions


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @frondruntime/sorus-core bumped from ^1.0.0-beta.3 to ^1.0.0-beta.4
  * devDependencies
    * @frondruntime/sorus bumped to 1.0.0-beta.4
    * @frondruntime/sorus-core bumped to 1.0.0-beta.4
  * peerDependencies
    * @frondruntime/sorus bumped from ^1.0.0-beta.3 to ^1.0.0-beta.4

## [1.0.0-beta.3](https://github.com/frondruntime/sorus/compare/sorus-form-v1.0.0-beta.2...sorus-form-v1.0.0-beta.3) (2026-12-27)


### ⚠ BREAKING CHANGES

* **sorus-form:** a reject inside run ends the submit Rejected with FormRejectedError; Invalid means run never ran
* **sorus-machine:** a move asks for exactly the commands its cell lists; Machine.handle's `to` names each state's commands and the `commands` field is removed

### Features

* **sorus-form:** a reject inside run ends the submit Rejected with FormRejectedError; Invalid means run never ran ([2b8eaa2](https://github.com/frondruntime/sorus/commit/2b8eaa22c70c923f2949099001e22c228e816d1e))
* **sorus-machine:** a move asks for exactly the commands its cell lists; Machine.handle's `to` names each state's commands and the `commands` field is removed ([2b8eaa2](https://github.com/frondruntime/sorus/commit/2b8eaa22c70c923f2949099001e22c228e816d1e))
* **sorus:** Source.inspect reports ids and dependencyIds ([2b8eaa2](https://github.com/frondruntime/sorus/commit/2b8eaa22c70c923f2949099001e22c228e816d1e))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @frondruntime/sorus-core bumped from ^1.0.0-beta.2 to ^1.0.0-beta.3
  * devDependencies
    * @frondruntime/sorus bumped to 1.0.0-beta.3
    * @frondruntime/sorus-core bumped to 1.0.0-beta.3
  * peerDependencies
    * @frondruntime/sorus bumped from ^1.0.0-beta.2 to ^1.0.0-beta.3

## [1.0.0-beta.2](https://github.com/frondruntime/sorus/compare/sorus-form-v1.0.0-beta.1...sorus-form-v1.0.0-beta.2) (2026-12-26)


### Miscellaneous Chores

* **sorus-form:** Synchronize sorus versions


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @frondruntime/sorus-core bumped from ^1.0.0-beta.1 to ^1.0.0-beta.2
  * devDependencies
    * @frondruntime/sorus bumped to 1.0.0-beta.2
    * @frondruntime/sorus-core bumped to 1.0.0-beta.2
  * peerDependencies
    * @frondruntime/sorus bumped from ^1.0.0-beta.1 to ^1.0.0-beta.2

## [1.0.0-beta.1](https://github.com/frondruntime/sorus/compare/sorus-form-v1.0.0-beta.0...sorus-form-v1.0.0-beta.1) (2026-12-22)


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
  * dependencies
    * @frondruntime/sorus-core bumped from ^1.0.0-beta.0 to ^1.0.0-beta.1
  * devDependencies
    * @frondruntime/sorus bumped to 1.0.0-beta.1
    * @frondruntime/sorus-core bumped to 1.0.0-beta.1
  * peerDependencies
    * @frondruntime/sorus bumped from ^1.0.0-beta.0 to ^1.0.0-beta.1

## [1.0.0-beta.0](https://github.com/frondruntime/sorus/compare/sorus-form-v0.1.0-alpha.3...sorus-form-v1.0.0-beta.0) (2026-12-21)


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
  * dependencies
    * @frondruntime/sorus-core bumped from ^0.4.1 to ^1.0.0-beta.0
  * devDependencies
    * @frondruntime/sorus bumped to 1.0.0-beta.0
    * @frondruntime/sorus-core bumped to 1.0.0-beta.0
  * peerDependencies
    * @frondruntime/sorus bumped from ^0.4.1 to ^1.0.0-beta.0

## [0.1.0-alpha.3](https://github.com/frondruntime/sorus/compare/sorus-form-v0.1.0-alpha.2...sorus-form-v0.1.0-alpha.3) (2026-12-14)


### Features

* **sorus-form:** breaking: starts in the declaration and make, rules in Form.rules ([#39](https://github.com/frondruntime/sorus/issues/39)) ([c9a2ae6](https://github.com/frondruntime/sorus/commit/c9a2ae605b70a8f529ff66a277be992527453267))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @frondruntime/sorus-core bumped from ^0.4.0 to ^0.4.1
  * devDependencies
    * @frondruntime/sorus bumped to 0.4.1
    * @frondruntime/sorus-core bumped to 0.4.1
  * peerDependencies
    * @frondruntime/sorus bumped from ^0.4.0 to ^0.4.1

## [0.1.0-alpha.2](https://github.com/frondruntime/sorus/compare/sorus-form-v0.1.0-alpha.1...sorus-form-v0.1.0-alpha.2) (2026-12-13)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @frondruntime/sorus-core bumped from ^0.3.2 to ^0.4.0
  * devDependencies
    * @frondruntime/sorus bumped to 0.4.0
    * @frondruntime/sorus-core bumped to 0.4.0
  * peerDependencies
    * @frondruntime/sorus bumped from ^0.3.2 to ^0.4.0

## [0.1.0-alpha.1](https://github.com/frondruntime/sorus/compare/sorus-form-v0.1.0-alpha.0...sorus-form-v0.1.0-alpha.1) (2026-12-09)


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @frondruntime/sorus-core bumped from ^0.3.1 to ^0.3.2
  * devDependencies
    * @frondruntime/sorus bumped to 0.3.2
    * @frondruntime/sorus-core bumped to 0.3.2
  * peerDependencies
    * @frondruntime/sorus bumped from ^0.3.1 to ^0.3.2

## 0.1.0-alpha.0 (2026-12-03)


### Features

* **sorus-form:** release the forms as 0.1.0-alpha.0 under the next dist-tag ([#31](https://github.com/frondruntime/sorus/issues/31)) ([776b51c](https://github.com/frondruntime/sorus/commit/776b51cedb286dbc9ca88ec3669cdd4f6c5412f7))
