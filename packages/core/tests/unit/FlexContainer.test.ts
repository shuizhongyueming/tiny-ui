import { describe, expect, it } from "vitest";
import TinyUI from "../../src/TinyUI";
import { Column } from "../../src/Column";
import { Container } from "../../src/Container";
import { DisplayObject } from "../../src/DisplayObject";
import { Row } from "../../src/Row";

const mockApp = {} as TinyUI;

function node(width: number, height: number): DisplayObject {
  const child = new DisplayObject(mockApp);
  child.setSize(width, height);
  child.pivotX = 0;
  child.pivotY = 0;
  return child;
}

describe("FlexContainer", () => {
  it("creates Row and Column through TinyUI factories", () => {
    const app = Object.create(TinyUI.prototype) as TinyUI;
    const row = app.createRow("Row", { gap: 8 });
    const column = app.createColumn("Column");

    expect(row).toBeInstanceOf(Row);
    expect(row).toBeInstanceOf(Container);
    expect(row.gap).toBe(8);
    expect(row.align).toBe("center");
    expect(column).toBeInstanceOf(Column);
    expect(column.align).toBe("start");
  });

  it("lays out Row children with the existing algorithm", () => {
    const row = new Row(mockApp, "Row", { gap: 10 });
    const a = node(100, 20);
    const b = node(50, 40);
    row.addChild(a);
    row.addChild(b);

    const result = row.layout();

    expect(result).toEqual({ width: 160, height: 40 });
    expect(a.y).toBe(10);
    expect(b.x).toBe(110);
    expect(b.y).toBe(0);
  });

  it("lays out Column children with the existing algorithm", () => {
    const column = new Column(mockApp, "Column", { gap: 5 });
    const a = node(20, 20);
    const b = node(40, 30);
    column.addChild(a);
    column.addChild(b);

    const result = column.layout();

    expect(result).toEqual({ width: 40, height: 55 });
    expect(b.y).toBe(25);
  });

  it("keeps unmanaged children outside layout without changing their geometry", () => {
    const row = new Row(mockApp, "Row", { gap: 10 });
    const background = node(500, 500);
    background.x = 7;
    background.y = 9;
    const a = node(100, 20);
    const b = node(50, 40);
    row.addUnmanagedChildAt(background, 0);
    row.addChild(a);
    row.addChild(b);

    const result = row.layout();

    expect(result).toEqual({ width: 160, height: 40 });
    expect(background.x).toBe(7);
    expect(background.y).toBe(9);
    expect(background.width).toBe(500);
    expect(row.children[0]).toBe(background);
  });

  it("switches a direct child between managed and unmanaged layout", () => {
    const row = new Row(mockApp);
    const child = node(40, 20);
    row.addUnmanagedChild(child);

    row.setChildLayoutManaged(child, true);
    expect(row.layout().width).toBe(40);

    child.x = 99;
    child.y = 88;
    row.setChildLayoutManaged(child, false);
    expect(row.layout()).toEqual({ width: 0, height: 0 });
    expect(child.x).toBe(99);
    expect(child.y).toBe(88);
  });

  it("rejects layout management changes for a non-child", () => {
    const row = new Row(mockApp);
    expect(() => row.setChildLayoutManaged(node(10, 10), true)).toThrow(
      "requires a direct child",
    );
  });

  it("restores a child to flow when addChild is called again", () => {
    const row = new Row(mockApp);
    const child = node(40, 20);
    row.addUnmanagedChild(child);
    row.addChild(child);

    expect(row.layout().width).toBe(40);
  });

  it("clears the old parent's unmanaged record on reparent", () => {
    const first = new Row(mockApp);
    const second = new Row(mockApp);
    const child = node(40, 20);
    first.addUnmanagedChild(child);

    second.addChild(child);

    expect(first.children).toHaveLength(0);
    expect(first.layout()).toEqual({ width: 0, height: 0 });
    expect(second.layout().width).toBe(40);
  });

  it("destroys unmanaged children and clears their records", () => {
    const row = new Row(mockApp);
    const child = node(40, 20);
    row.addUnmanagedChild(child);

    row.destroy();

    expect(child.destroyed).toBe(true);
    expect(row.children).toHaveLength(0);
    expect((row as any).unmanagedChildren.size).toBe(0);
  });

  it("returns zero size when every child is unmanaged", () => {
    const column = new Column(mockApp);
    column.addUnmanagedChild(node(100, 100));
    column.addUnmanagedChild(node(200, 200));

    expect(column.layout()).toEqual({ width: 0, height: 0 });
  });

  it("skips visible=false but preserves alpha=0 children", () => {
    const row = new Row(mockApp, "Row", { gap: 10 });
    const hidden = node(100, 20);
    const transparent = node(50, 20);
    const visible = node(30, 20);
    hidden.visible = false;
    transparent.alpha = 0;
    row.addChild(hidden);
    row.addChild(transparent);
    row.addChild(visible);

    expect(row.layout().width).toBe(90);
  });

  it("supports nested Row and Column nodes", () => {
    const inner = new Row(mockApp, "Inner", { gap: 5 });
    inner.addChild(node(20, 20));
    inner.addChild(node(20, 20));
    expect(inner.layout()).toEqual({ width: 45, height: 20 });
    const outer = new Column(mockApp, "Outer", { gap: 5 });
    const bottom = node(100, 20);
    outer.addChild(inner);
    outer.addChild(bottom);

    expect(outer.layout()).toEqual({ width: 100, height: 45 });
    expect(inner.width).toBe(45);
    expect(bottom.y).toBe(25);
  });
});
