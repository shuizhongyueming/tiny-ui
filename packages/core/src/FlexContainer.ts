import { Container } from "./Container";
import type { DisplayObject } from "./DisplayObject";
import type TinyUI from "./TinyUI";
import type {
  CrossAlign,
  JustifyContent,
  RowLayoutOptions,
  RowLayoutResult,
} from "./utils/layout";

export abstract class FlexContainer extends Container {
  gap: number;
  gaps?: number[];
  align: CrossAlign;
  justify: JustifyContent;
  private unmanagedChildren = new Set<DisplayObject>();
  private growFactors = new Map<DisplayObject, number>();
  private growResolver?: (child: DisplayObject) => number;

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
    this.justify = options.justify ?? "start";
    if (typeof options.grow === "function") {
      this.growResolver = options.grow;
    } else if (options.grow instanceof Map) {
      for (const [child, factor] of options.grow) {
        if (Number.isFinite(factor) && factor > 0) {
          this.growFactors.set(child, factor);
        }
      }
    }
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

  setGrow(child: DisplayObject, factor: number): void {
    if (child.parent !== this) {
      throw new Error("setGrow requires a direct child");
    }
    if (!Number.isFinite(factor) || factor <= 0) {
      this.growFactors.delete(child);
      return;
    }
    this.growFactors.set(child, factor);
  }

  getGrow(child: DisplayObject): number {
    if (this.growFactors.has(child)) {
      return this.growFactors.get(child) ?? 0;
    }
    if (this.growResolver) {
      const raw = this.growResolver(child);
      return Number.isFinite(raw) && raw > 0 ? raw : 0;
    }
    return 0;
  }

  protected getLayoutOptions(): RowLayoutOptions {
    return {
      gap: this.gap,
      gaps: this.gaps,
      align: this.align,
      justify: this.justify,
      grow: (child: DisplayObject): number => this.getGrow(child),
    };
  }

  override removeChild(child: DisplayObject): void {
    this.unmanagedChildren.delete(child);
    this.growFactors.delete(child);
    super.removeChild(child);
  }

  override destroy(): void {
    this.unmanagedChildren.clear();
    this.growFactors.clear();
    super.destroy();
  }

  abstract layout(): RowLayoutResult;
}
