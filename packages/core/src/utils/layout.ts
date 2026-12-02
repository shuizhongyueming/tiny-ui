import type { DisplayObject } from "../DisplayObject";

/* ============================================================================
   LAYOUT — 轻量 flex 排版。

   TinyUI 的 `DisplayObject` 只有 x / y / anchor，没有流式布局：想排「图标 + 文字」
   或「标签 + 数值」，只能手工算每个子节点的位置、间距、交叉轴对齐、容器尺寸。
   这段代码在业务里被重复了太多次，而且每次都容易错在一个地方 —— **垂直对齐**。

   为什么不能简单地"都设 anchorY=0 顶对齐"或"都居中对齐"：
   - 顶对齐：Text 盒顶有 topPadding，文字 ink 在盒内偏下，图标却贴盒顶 → 图标偏高；
   - 居中对齐：不同字号的**字形高度**不同，中心重合会让大字上下各溢出一截；
   - 用 `height` 算底边：Text 的 height 是**行盒**高，行高 ≠ 字形高 → 仍差几像素。
   CSS 里 inline 元素共享**基线**，所以这里也按基线对齐（`align: "baseline"`）。

   与 `components/utils/adjustTo` 的区别：adjustTo 是"把 A 摆到 B 的某个角"的单次
   对齐；这里是流式排列 —— 依次放置、统一间距、交叉轴对齐，并算出容器尺寸。

   用法：
   ```ts
   const row = app.createContainer("row");
   row.anchorX = 1;                      // 容器锚点由调用方决定
   row.addChild(icon);
   row.addChild(label);
   layoutRow(row, [icon, label], { gap: 8, align: "baseline" });
   // 内容变了（文本更新、图标显隐）→ 再调一次即可
   ```
   ============================================================================ */

/** 交叉轴对齐方式。 */
export type CrossAlign = "start" | "center" | "end" | "baseline";

/** 主轴对齐方式。 */
export type JustifyContent = "start" | "center" | "end" | "space-between";

export interface RowLayoutOptions {

  /** 子节点之间的间距（像素，单位为节点的本地坐标系）。默认 0。 */
  gap?: number;
  /**
   * 逐项间距，优先于 `gap`。长度应为 `children.length - 1`。
   * DOM 里相邻元素的 margin 常常不同（教程层是 6 和 14），单个 gap 表达不了。
   */
  gaps?: number[];
  /** 交叉轴对齐。row 默认 "center"，column 默认 "start"。 */
  align?: CrossAlign;
  /** 主轴对齐方式。默认 "start"。容器主轴尺寸为 0 或小于内容总宽/高时退化为 "start"。 */
  justify?: JustifyContent;
  /** 按子节点设置的主轴伸展系数（默认 0）。剩余主轴尺寸 > 0 时按比例分配。 */
  grow?: Map<DisplayObject, number> | ((child: DisplayObject) => number);
}

export interface RowLayoutResult {
  /** 排列后的总宽度。 */
  width: number;
  /** 排列后的总高度（交叉轴）。 */
  height: number;
}

/* 布局只读 layoutBounds，**不乘 scale**。
   scaleX/scaleY 是视觉变换（对应 CSS transform），改了不影响布局 ——
   这正是动画不会把排版带偏的原因。要把 Bitmap 显示成目标尺寸请用 setSize()。 */

interface MainAxisPlan {
  sizes: number[];
  startOffset: number;
  extraGap: number;
  finalMain: number;
}

function resolveGrowFactor(
  node: DisplayObject,
  grow?: Map<DisplayObject, number> | ((child: DisplayObject) => number),
): number {
  if (!grow) return 0;
  const raw = typeof grow === "function" ? grow(node) : grow.get(node);
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : 0;
}

/** 计算主轴方向上的 grow 尺寸分配、justify 起点偏移与额外间距。 */
function planMainAxis(
  baseSizes: number[],
  nodes: DisplayObject[],
  containerMain: number,
  options: RowLayoutOptions,
): MainAxisPlan {
  const gap = options.gap ?? 0;
  const gaps = options.gaps;
  const justify = options.justify ?? "start";

  let totalGaps = 0;
  for (let i = 0; i < baseSizes.length - 1; i++) {
    totalGaps += gaps ? (gaps[i] ?? gap) : gap;
  }

  let totalBase = 0;
  for (let i = 0; i < baseSizes.length; i++) {
    totalBase += baseSizes[i];
  }
  const baseContentMain = totalBase + totalGaps;

  const growFactors = nodes.map((node) => resolveGrowFactor(node, options.grow));
  let totalGrow = 0;
  for (let i = 0; i < growFactors.length; i++) {
    totalGrow += growFactors[i];
  }

  const remainingForGrow = containerMain - baseContentMain;
  const applyGrow = containerMain > 0 && remainingForGrow > 0 && totalGrow > 0;

  const sizes = baseSizes.map((base, i) =>
    applyGrow && growFactors[i] > 0
      ? base + (remainingForGrow * growFactors[i]) / totalGrow
      : base,
  );

  let contentMain = totalGaps;
  for (let i = 0; i < sizes.length; i++) {
    contentMain += sizes[i];
  }

  const freeSpace = containerMain - contentMain;
  const canJustify = containerMain > 0 && freeSpace > 0;

  let startOffset = 0;
  let extraGap = 0;
  if (canJustify) {
    switch (justify) {
      case "center":
        startOffset = freeSpace / 2;
        break;
      case "end":
        startOffset = freeSpace;
        break;
      case "space-between":
        if (sizes.length > 1) {
          extraGap = freeSpace / (sizes.length - 1);
        }
        break;
      case "start":
      default:
        break;
    }
  }

  const finalMain =
    applyGrow || (canJustify && justify !== "start") ? containerMain : contentMain;

  return { sizes, startOffset, extraGap, finalMain };
}

/**
 * 把一组节点水平排成一行，写入 `container` 的 width / height。
 *
 * 子节点的 `x` / `y` 会被覆盖；**排列用的是 `pivotX` / `pivotY`** —— 它决定 `x`/`y`
 *  指向节点上的哪个点，布局要摆的是「左上角」，所以按 pivot 补偿（排列在容器本地坐标里进行
 * 子节点的本地坐标系里做，再换算成左上角），所以调用方可以自由设锚点。
 *
 * @param container 承载这些子节点的容器（必须已经 addChild 过它们）
 * @param children 参与排列的子节点（顺序 = 从左到右）
 * @param options 间距 / 交叉轴对齐
 * @returns 计算出的总宽高
 */
export function layoutRow(
  container: DisplayObject,
  children: DisplayObject[],
  options: RowLayoutOptions = {},
): RowLayoutResult {
  const gap = options.gap ?? 0;
  const gaps = options.gaps;
  const align = options.align ?? "center";
  const items = children
    .filter((node) => node && node.visible !== false)
    .map((node) => ({ node, bounds: node.layoutBounds }));

  if (items.length === 0) {
    container._setWidth(0);
    container._setHeight(0);
    return { width: 0, height: 0 };
  }

  let maxHeight = 0;
  let maxBaseline = 0;
  let belowBaseline = 0;
  for (const { node, bounds } of items) {
    const baseline = node.baselineOffset;
    if (bounds.height > maxHeight) maxHeight = bounds.height;
    if (baseline > maxBaseline) maxBaseline = baseline;
    if (node.height - baseline > belowBaseline) {
      belowBaseline = node.height - baseline;
    }
  }
  const rowHeight =
    align === "baseline" ? maxBaseline + belowBaseline : maxHeight;

  const plan = planMainAxis(
    items.map((item) => item.bounds.width),
    items.map((item) => item.node),
    container.width,
    options,
  );

  let cursor = plan.startOffset;
  for (let i = 0; i < items.length; i++) {
    const { node, bounds } = items[i];
    node.x = cursor - bounds.x + node.pivotX * node.width;

    switch (align) {
      case "start":
        node.y = -bounds.y + node.pivotY * node.height;
        break;
      case "end":
        node.y = rowHeight - bounds.y - bounds.height + node.pivotY * node.height;
        break;
      case "baseline":
        node.y = maxBaseline - node.baselineOffset + node.pivotY * node.height;
        break;
      case "center":
      default:
        node.y = (rowHeight - bounds.height) / 2 - bounds.y + node.pivotY * node.height;
        break;
    }

    if (i < items.length - 1) {
      cursor += plan.sizes[i] + (gaps ? gaps[i] ?? gap : gap) + plan.extraGap;
    }
  }

  container._setWidth(plan.finalMain);
  container._setHeight(rowHeight);
  return { width: plan.finalMain, height: rowHeight };
}

/**
 * 把一组节点垂直排成一列（纵向 flex）。
 *
 * 交叉轴对齐语义与 `layoutRow` 一致，只是轴线互换。
 */
export function layoutColumn(
  container: DisplayObject,
  children: DisplayObject[],
  options: RowLayoutOptions = {},
): RowLayoutResult {
  const gap = options.gap ?? 0;
  const gaps = options.gaps;
  const align = options.align ?? "start";
  const items = children
    .filter((node) => node && node.visible !== false)
    .map((node) => ({ node, bounds: node.layoutBounds }));

  if (items.length === 0) {
    container._setWidth(0);
    container._setHeight(0);
    return { width: 0, height: 0 };
  }

  let maxWidth = 0;
  for (const { bounds } of items) {
    maxWidth = Math.max(maxWidth, bounds.width);
  }

  const plan = planMainAxis(
    items.map((item) => item.bounds.height),
    items.map((item) => item.node),
    container.height,
    options,
  );

  let cursor = plan.startOffset;
  for (let i = 0; i < items.length; i++) {
    const { node, bounds } = items[i];
    node.y = cursor - bounds.y + node.pivotY * node.height;

    switch (align) {
      case "center":
        node.x = (maxWidth - bounds.width) / 2 - bounds.x + node.pivotX * node.width;
        break;
      case "end":
        node.x = maxWidth - bounds.x - bounds.width + node.pivotX * node.width;
        break;
      case "start":
      case "baseline":
      default:
        node.x = -bounds.x + node.pivotX * node.width;
        break;
    }

    if (i < items.length - 1) {
      cursor += plan.sizes[i] + (gaps ? gaps[i] ?? gap : gap) + plan.extraGap;
    }
  }

  container._setWidth(maxWidth);
  container._setHeight(plan.finalMain);
  return { width: maxWidth, height: plan.finalMain };
}
