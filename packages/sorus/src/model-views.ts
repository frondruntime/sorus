/** View ownership recorded only while Model.restore decodes its input. */
interface OwnedView {
  dispose(): void;
}

export class ModelViews {
  private byModel: Map<object, Array<OwnedView>> | undefined;
  private all: Array<OwnedView> | undefined;
  private merged: Array<Array<OwnedView>> | undefined;

  decode<Value>(decode: (input: unknown) => Value, input: unknown): Value {
    const previousCapture = capture;
    const previousConstruction = construction;
    capture = this;
    construction = undefined;
    try {
      return decode(input);
    } finally {
      construction = previousConstruction;
      capture = previousCapture;
    }
  }

  own(model: object, views: Array<OwnedView>): void {
    this.byModel ??= new Map();
    this.byModel.set(model, views);
  }

  add(view: OwnedView): void {
    this.all ??= [];
    this.all.push(view);
  }

  get hasViews(): boolean {
    return this.all !== undefined;
  }

  merge(model: object): void {
    const views = this.byModel?.get(model);
    if (views !== undefined) {
      this.merged ??= [];
      this.merged.push(views);
      this.byModel?.delete(model);
    }
  }

  disposeMerged(): void {
    if (this.merged === undefined) return;
    for (const views of this.merged) {
      for (const view of views) view.dispose();
    }
  }

  disposeAll(): void {
    if (this.all === undefined) return;
    for (let index = this.all.length - 1; index >= 0; index--) {
      this.all[index]?.dispose();
    }
    this.all = undefined;
  }
}

let capture: ModelViews | undefined;
// An empty scope takes no allocation. A nested construction replaces the slot
// until its full constructor, including subclass initializers, has returned.
let construction: true | Array<OwnedView> | undefined;

export const capturingModelViews = (): boolean => capture !== undefined;

export const withModelViews = <Model extends object, First, Second, Third>(
  build: (first: First, second: Second, third: Third) => Model,
  first: First,
  second: Second,
  third: Third,
): Model => {
  const previous = construction;
  construction = true;
  try {
    const model = build(first, second, third);
    if (Array.isArray(construction)) capture?.own(model, construction);
    return model;
  } finally {
    construction = previous;
  }
};

export const recordModelView = <View extends OwnedView>(view: View): View => {
  if (construction !== undefined) {
    if (construction === true) construction = [];
    construction.push(view);
    // Keep this even if a later field initializer throws before there is an owner.
    capture?.add(view);
  }
  return view;
};
