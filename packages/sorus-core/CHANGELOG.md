# Changelog

## [1.0.0-beta.4](https://github.com/frondruntime/sorus/compare/sorus-core-v1.0.0-beta.3...sorus-core-v1.0.0-beta.4) (2026-12-27)


### Miscellaneous Chores

* **sorus-core:** Synchronize sorus versions

## [1.0.0-beta.3](https://github.com/frondruntime/sorus/compare/sorus-core-v1.0.0-beta.2...sorus-core-v1.0.0-beta.3) (2026-12-27)


### Miscellaneous Chores

* **sorus-core:** Synchronize sorus versions

## [1.0.0-beta.2](https://github.com/frondruntime/sorus/compare/sorus-core-v1.0.0-beta.1...sorus-core-v1.0.0-beta.2) (2026-12-26)


### Documentation

* install with [@next](https://github.com/next) in the READMEs of sorus, sorus-core, sorus-react, and sorus-effect ([#54](https://github.com/frondruntime/sorus/issues/54)) ([5480d8d](https://github.com/frondruntime/sorus/commit/5480d8d028a3ddb0b26b51dae15723ef2e5d6266))

## [1.0.0-beta.1](https://github.com/frondruntime/sorus/compare/sorus-core-v1.0.0-beta.0...sorus-core-v1.0.0-beta.1) (2026-12-22)


### Miscellaneous Chores

* **sorus-core:** Synchronize sorus versions

## [1.0.0-beta.0](https://github.com/frondruntime/sorus/compare/sorus-core-v0.4.1...sorus-core-v1.0.0-beta.0) (2026-12-21)


### Features

* one 1.0.0-beta version line for every published package ([3cfc6c4](https://github.com/frondruntime/sorus/commit/3cfc6c4d80bfc046a19b372d1409d241458b3bd8))


### Bug Fixes

* **sorus-form:** distinct field ids for each form of one class ([3cfc6c4](https://github.com/frondruntime/sorus/commit/3cfc6c4d80bfc046a19b372d1409d241458b3bd8))
* **sorus:** throw when a write.modify recipe writes a class instance in place ([3cfc6c4](https://github.com/frondruntime/sorus/commit/3cfc6c4d80bfc046a19b372d1409d241458b3bd8))


### Performance Improvements

* **sorus:** reduce work in batched writes, graph updates and staged edits ([3cfc6c4](https://github.com/frondruntime/sorus/commit/3cfc6c4d80bfc046a19b372d1409d241458b3bd8))


### Documentation

* **sorus:** name the release the hooked box is measured against ([3cfc6c4](https://github.com/frondruntime/sorus/commit/3cfc6c4d80bfc046a19b372d1409d241458b3bd8))

## [0.4.1](https://github.com/frondruntime/sorus/compare/sorus-core-v0.4.0...sorus-core-v0.4.1) (2026-12-14)


### Miscellaneous Chores

* **sorus-core:** Synchronize sorus versions

## [0.4.0](https://github.com/frondruntime/sorus/compare/sorus-core-v0.3.2...sorus-core-v0.4.0) (2026-12-13)


### Performance Improvements

* **sorus-core:** faster graph walks and smaller cells, with cycle recovery fixes ([#37](https://github.com/frondruntime/sorus/issues/37)) ([41817a9](https://github.com/frondruntime/sorus/commit/41817a997ed918e2a87bd9681313cd0bb56c2ca6))

## [0.3.2](https://github.com/frondruntime/sorus/compare/sorus-core-v0.3.1...sorus-core-v0.3.2) (2026-12-09)


### Documentation

* **sorus:** point agents at the TypeScript source each package ships ([#34](https://github.com/frondruntime/sorus/issues/34)) ([5bc3457](https://github.com/frondruntime/sorus/commit/5bc3457abfeb799a8c067e1908c98f7dbad71107))

## [0.3.1](https://github.com/frondruntime/sorus/compare/sorus-core-v0.3.0...sorus-core-v0.3.1) (2026-12-01)


### Documentation

* rebuild the package READMEs on the root README's summary ([#27](https://github.com/frondruntime/sorus/issues/27)) ([2566094](https://github.com/frondruntime/sorus/commit/25660941d755fca22df632cb267b4e06ded7e5e7))

## [0.3.0](https://github.com/frondruntime/sorus/compare/sorus-core-v0.2.1...sorus-core-v0.3.0) (2026-11-30)


### ⚠ BREAKING CHANGES

* Pinna is renamed Sorus. Install `@frondruntime/sorus`, `sorus-core`, `sorus-react`, and `sorus-effect`. `PinnaError`, `PinnaUsageError`, `isPinnaError`, `PinnaModel`, and the other `Pinna*` exports are `Sorus*`; error codes start with `sorus/`; the brand key is `sorusErrorKey` (`"~sorus/Error"`). No old name is re-exported.

### Code Refactoring

* rename Pinna to Sorus ([#25](https://github.com/frondruntime/sorus/issues/25)) ([ad3bcf7](https://github.com/frondruntime/sorus/commit/ad3bcf749235e16caf8d44e60115998a29c6287b))

## [0.2.1](https://github.com/frondruntime/pinna/compare/pinna-core-v0.2.0...pinna-core-v0.2.1) (2026-11-26)


### Bug Fixes

* typecheck the bench's Node worker against @types/node 24 and 26 ([#11](https://github.com/frondruntime/pinna/issues/11)) ([7525dd8](https://github.com/frondruntime/pinna/commit/7525dd869757af0d8367a4adc93613f11526badf))

## [0.2.0](https://github.com/frondruntime/pinna/compare/pinna-core-v0.1.0...pinna-core-v0.2.0) (2026-11-26)


### ⚠ BREAKING CHANGES

* the flat exports of 0.1 (`box`, `computed`, `update`, `schemaBox`, `watchScoped`, and the rest) are replaced by members of their type's module, and errors match by `_tag` or `code`, not by class or message.

### Features

* Pinna 0.2.0, every call on its type's module, and a rewritten core ([#8](https://github.com/frondruntime/pinna/issues/8)) ([3d88919](https://github.com/frondruntime/pinna/commit/3d8891932905534a85e18f5990f1a74ad4be93f3))

## [0.1.0](https://github.com/frondruntime/pinna/compare/pinna-core-v0.0.1...pinna-core-v0.1.0) (2026-11-21)


### Bug Fixes

* **core:** accumulate hook failures across settlement ([ce4cdf5](https://github.com/frondruntime/pinna/commit/ce4cdf56d29dd25bf036767c151048eebc6e0d43))
* **core:** begin a hook added twice only once ([3d727f4](https://github.com/frondruntime/pinna/commit/3d727f42afa952a9f90e64d031224352c0fda442))
* **core:** bound reentrant cached refreshes ([d7f690f](https://github.com/frondruntime/pinna/commit/d7f690fad6fd1dcbed264fb78a3a2bd968eb446b))
* **core:** index wide nested dependency reads ([6bfb31f](https://github.com/frondruntime/pinna/commit/6bfb31f5f913b45222018b71ea93073985f5d9ae))
* **core:** index wide nested reads in reruns that add no edge ([d671062](https://github.com/frondruntime/pinna/commit/d6710628920dda180a3983ccf99f4e39f0f5eca7))
* **core:** keep cached values across depth suspensions ([b864411](https://github.com/frondruntime/pinna/commit/b864411e1326af8a665cd279acbe23f2c82a39be))
* **core:** make every stale read wait once a compute caught a wait ([6251bb9](https://github.com/frondruntime/pinna/commit/6251bb93f2dde858082dfdf7d09850509f7f0d64))
* **core:** refresh walk results after intervening writes ([f31735a](https://github.com/frondruntime/pinna/commit/f31735a20c3f979215389f30646f40d55ea0652b))
* **core:** stamp a computed's kept error with the clock its run began at ([0a5c0fc](https://github.com/frondruntime/pinna/commit/0a5c0fcd5066048cf8d570d0915f3e00ac9dd109))
* **core:** stamp an error a cycle leaves mid-walk with the clock the walk began at ([5a97bf3](https://github.com/frondruntime/pinna/commit/5a97bf39a24f2446010e7c3a1c9eaf9bcada551d))
* **pinna:** let an unobserved collection rows forget the rows it returned ([76583d6](https://github.com/frondruntime/pinna/commit/76583d697055d1bc93e166306be76817e1840ed6))
* **pinna:** let an unobserved row(key) forget the row a write replaced ([a605a16](https://github.com/frondruntime/pinna/commit/a605a167d01c735a662bdb44e3a38dbd00b8889f))
* **pinna:** preserve update guards through untracked ([e6fb5e4](https://github.com/frondruntime/pinna/commit/e6fb5e4de1e33cb522bf8f3468befdf735227250))
