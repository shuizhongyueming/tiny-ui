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

  it("aligns Row children with justify=center and justify=end inside container width", () => {
    const centerRow = new Row(mockApp, "Row", { gap: 10, justify: "center" });
    centerRow.width = 300;
    const ca = node(100, 20);
    const cb = node(50, 20);
    centerRow.addChild(ca);
    centerRow.addChild(cb);

    const centerResult = centerRow.layout();
    expect(centerResult).toEqual({ width: 300, height: 20 });
    expect(ca.x).toBe(70); // (300 - 160) / 2
    expect(cb.x).toBe(180); // 70 + 100 + 10

    const endRow = new Row(mockApp, "Row", { gap: 10, justify: "end" });
    endRow.width = 300;
    const ea = node(100, 20);
    const eb = node(50, 20);
    endRow.addChild(ea);
    endRow.addChild(eb);

    const endResult = endRow.layout();
    expect(endResult).toEqual({ width: 300, height: 20 });
    expect(ea.x).toBe(140); // 300 - 160
    expect(eb.x).toBe(250);
  });

  it("distributes remaining space with justify=space-between in Row", () => {
    const row = new Row(mockApp, "Row", { gap: 10, justify: "space-between" });
    row.width = 240;
    const a = node(40, 20);
    const b = node(40, 20);
    const c = node(40, 20);
    row.addChild(a);
    row.addChild(b);
    row.addChild(c);

    const result = row.layout();
    // base = 40*3 + 10*2 = 140, free = 100, extraGap = 50 -> step = 40 + 10 + 50 = 100
    expect(result).toEqual({ width: 240, height: 20 });
    expect(a.x).toBe(0);
    expect(b.x).toBe(100);
    expect(c.x).toBe(200);
  });

  it("places single child at start when justify=space-between", () => {
    const row = new Row(mockApp, "Row", { justify: "space-between" });
    row.width = 200;
    const a = node(40, 20);
    row.addChild(a);

    expect(row.layout()).toEqual({ width: 200, height: 20 });
    expect(a.x).toBe(0);
  });

  it("allocates remaining width proportionally with setGrow and options.grow", () => {
    const row = new Row(mockApp, "Row", { gap: 10 });
    row.width = 300;
    const a = node(50, 20);
    const b = node(30, 20);
    const c = node(40, 20);
    row.addChild(a);
    row.addChild(b);
    row.addChild(c);
    row.setGrow(a, 1);
    row.setGrow(b, 2);

    // base = 50 + 10 + 30 + 10 + 40 = 140, remaining = 160
    // a gets 160 * (1/3), b gets 160 * (2/3)
    const result = row.layout();
    expect(result).toEqual({ width: 300, height: 20 });
    expect(a.x).toBe(0);
    expect(b.x).toBeCloseTo(50 + 160 / 3 + 10, 6);
    expect(c.x).toBeCloseTo(300 - 40, 6);

    // Re-layout remains idempotent when container width stays 300
    const second = row.layout();
    expect(second).toEqual({ width: 300, height: 20 });
    expect(c.x).toBeCloseTo(260, 6);

    // options.grow Map support + setChildLayoutManaged preserved
    const growMap = new Map<DisplayObject, number>();
    const m1 = node(20, 20);
    const m2 = node(20, 20);
    const unmanaged = node(200, 20);
    growMap.set(m1, 1);
    growMap.set(unmanaged, 5);
    const row2 = new Row(mockApp, "Row2", { gap: 10, grow: growMap });
    row2.width = 200;
    row2.addChild(m1);
    row2.addChild(m2);
    row2.addUnmanagedChild(unmanaged);

    expect(row2.layout()).toEqual({ width: 200, height: 20 });
    expect(m2.x).toBe(180); // 200 - 20; unmanaged did not steal grow
    row2.setChildLayoutManaged(unmanaged, true);
    expect(row2.getGrow(unmanaged)).toBe(5);
  });

  it("supports justify and grow in Column", () => {
    const colCenter = new Column(mockApp, "ColCenter", { gap: 10, justify: "center" });
    colCenter.height = 200;
    const ca = node(30, 40);
    const cb = node(30, 50);
    colCenter.addChild(ca);
    colCenter.addChild(cb);

    expect(colCenter.layout()).toEqual({ width: 30, height: 200 });
    expect(ca.y).toBe(50); // (200 - 100) / 2
    expect(cb.y).toBe(100);

    const colBetween = new Column(mockApp, "ColBetween", { justify: "space-between" });
    colBetween.height = 200;
    const ba = node(30, 20);
    const bb = node(30, 30);
    colBetween.addChild(ba);
    colBetween.addChild(bb);

    expect(colBetween.layout()).toEqual({ width: 30, height: 200 });
    expect(ba.y).toBe(0);
    expect(bb.y).toBe(170);

    const colGrow = new Column(mockApp, "ColGrow", { gap: 10 });
    colGrow.height = 200;
    const ga = node(30, 20);
    const gb = node(30, 30);
    colGrow.addChild(ga);
    colGrow.addChild(gb);
    colGrow.setGrow(ga, 1);

    expect(colGrow.layout()).toEqual({ width: 30, height: 200 });
    expect(ga.y).toBe(0);
    expect(gb.y).toBe(170); // ga grew from 20 to 160, + 10 gap
  });

  it("degrades justify to start and ignores grow when container size is 0 or overflowing", () => {
    const zeroRow = new Row(mockApp, "Zero", { gap: 10, justify: "center" });
    const za = node(50, 20);
    const zb = node(50, 20);
    zeroRow.addChild(za);
    zeroRow.addChild(zb);
    zeroRow.setGrow(za, 2);

    expect(zeroRow.layout()).toEqual({ width: 110, height: 20 });
    expect(za.x).toBe(0);
    expect(zb.x).toBe(60);

    const overflowCol = new Column(mockApp, "Overflow", { gap: 10, justify: "end" });
    overflowCol.height = 80;
    const oa = node(20, 50);
    const ob = node(20, 60);
    overflowCol.addChild(oa);
    overflowCol.addChild(ob);
    overflowCol.setGrow(oa, 1);

    // base = 120 > 80 -> degrades to start, grow ignored, height becomes 120
    expect(overflowCol.layout()).toEqual({ width: 20, height: 120 });
    expect(oa.y).toBe(0);
    expect(ob.y).toBe(60);
  });

  it("rejects setGrow for non-direct child and cleans up on removeChild", () => {
    const row = new Row(mockApp);
    const outsider = node(10, 10);
    expect(() => row.setGrow(outsider, 1)).toThrow("requires a direct child");

    const child = node(10, 10);
    row.addChild(child);
    row.setGrow(child, 2);
    expect(row.getGrow(child)).toBe(2);

    row.removeChild(child);
    expect(row.getGrow(child)).toBe(0);
  });
});
