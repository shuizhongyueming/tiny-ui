import { Container } from "./Container";
import type { DisplayObject } from "./DisplayObject";
import type TinyUI from "./TinyUI";
import type { CrossAlign, RowLayoutOptions, RowLayoutResult } from "./utils/layout";

export abstract class FlexContainer extends Container {
  gap: number;
  gaps?: number[];
  align: CrossAlign;
  private unmanagedChildren = new Set<DisplayObject>();

  constructor(
    app: TinyUI,
    name: string,
    defaultAlign: CrossAlign,
    options: RowLayoutOptions = {},
  ) {
    super(app, name);
    this.gap = options.gap ?? 0;
    this.gaps = options.gaps;
    this.align = options.align ?? defaultAlign;
  }

  protected get flowChildren(): DisplayObject[] {
    return this.children.filter((child) => !this.unmanagedChildren.has(child));
  }

  override addChild(child: DisplayObject): void {
    this.unmanagedChildren.delete(child);
    super.addChild(child);
  }

  override addChildAt(child: DisplayObject, index: number): void {
    this.unmanagedChildren.delete(child);
    super.addChildAt(child, index);
  }

  addUnmanagedChild(child: DisplayObject): void {
    super.addChild(child);
    this.unmanagedChildren.add(child);
  }

  addUnmanagedChildAt(child: DisplayObject, index: number): void {
    super.addChildAt(child, index);
    this.unmanagedChildren.add(child);
  }

  setChildLayoutManaged(child: DisplayObject, managed: boolean): void {
    if (child.parent !== this) {
      throw new Error("setChildLayoutManaged requires a direct child");
    }
    if (managed) this.unmanagedChildren.delete(child);
    else this.unmanagedChildren.add(child);
  }

  override removeChild(child: DisplayObject): void {
    this.unmanagedChildren.delete(child);
    super.removeChild(child);
  }

  override destroy(): void {
    this.unmanagedChildren.clear();
    super.destroy();
  }

  abstract layout(): RowLayoutResult;
}
