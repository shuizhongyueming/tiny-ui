import type { BBCodeTag } from "./BBCodeParser";

export interface TextStyleState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  fontSize: number;
  fontFamily: string;
  color: string;
  opacity: number;
  visible: boolean;
  background?: string;
  offsetX: number;
  offsetY: number;
  offsetYIsPercentage: boolean;
  stroke: boolean;
  outline?: string;
  outlineBack?: string;
  lineThickness: number;
  // Text 级描边（来自 Text.borderColor/borderWidth，非标签），
  // 独立于 lineThickness，避免影响下划线/删除线/空心描边的粗细
  borderColor?: string;
  borderWidth?: number;
}

export interface RenderUnit {
  text: string;
  style: TextStyleState;
  x: number;
  y: number;
  width: number;
  height: number;
  ascent: number;
  lineIndex: number;
}

export interface LineInfo {
  units: RenderUnit[];
  width: number;
  height: number;
  baseline: number;
}

export function createDefaultStyle(
  baseFontSize: number,
  baseFontFamily: string,
  baseColor: string
): TextStyleState {
  return {
    bold: false,
    italic: false,
    underline: false,
    strikethrough: false,
    fontSize: baseFontSize,
    fontFamily: baseFontFamily,
    color: baseColor,
    opacity: 100,
    visible: true,
    background: undefined,
    offsetX: 0,
    offsetY: 0,
    offsetYIsPercentage: false,
    stroke: false,
    outline: undefined,
    outlineBack: undefined,
    lineThickness: 0.05,
    borderColor: undefined,
    borderWidth: undefined,
  };
}

const HEX8_RE = /^#([0-9a-fA-F]{8})$/;
const HEX4_RE = /^#([0-9a-fA-F]{4})$/;

/**
 * 规范化 CSS 颜色字符串：把 8 位 `#RRGGBBAA` 与 4 位 `#RGBA` 转为标准 `rgba(r,g,b,a)`。
 *
 * vivo / OPPO 等 Native Canvas2D 不支持 CSS Color 4 的带透明通道十六进制语法，
 * 赋值 `#RRGGBBAA` 会静默回退为纯黑 `#000000`；转为 `rgba()` 在所有浏览器与 Native 宿主上语义一致。
 */
export function normalizeCssColor(color: string): string {
  if (typeof color !== "string") return color;
  const trimmed = color.trim();
  if (trimmed.charCodeAt(0) !== 35) return color; // '#'
  const m8 = HEX8_RE.exec(trimmed);
  if (m8) {
    const hex = m8[1];
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    const a = Math.round((parseInt(hex.slice(6, 8), 16) / 255) * 10000) / 10000;
    return `rgba(${r},${g},${b},${a})`;
  }
  const m4 = HEX4_RE.exec(trimmed);
  if (m4) {
    const hex = m4[1];
    const r = parseInt(hex[0] + hex[0], 16);
    const g = parseInt(hex[1] + hex[1], 16);
    const b = parseInt(hex[2] + hex[2], 16);
    const a = Math.round((parseInt(hex[3] + hex[3], 16) / 255) * 10000) / 10000;
    return `rgba(${r},${g},${b},${a})`;
  }
  return color;
}

export function applyTagToStyle(
  style: TextStyleState,
  tag: BBCodeTag,
  baseFontSize: number
): TextStyleState {
  const newStyle = { ...style };

  switch (tag.name) {
    case "b":
      newStyle.bold = true;
      break;
    case "i":
      newStyle.italic = true;
      break;
    case "u":
      newStyle.underline = true;
      break;
    case "s":
      newStyle.strikethrough = true;
      break;
    case "size":
      if (tag.value) {
        const ratio = parseFloat(tag.value);
        if (!isNaN(ratio)) {
          const clampedRatio = Math.max(0.1, Math.min(5, ratio));
          newStyle.fontSize = baseFontSize * clampedRatio;
        }
      }
      break;
    case "font":
      if (tag.value) {
        newStyle.fontFamily = tag.value;
      }
      break;
    case "color":
      if (tag.value) {
        newStyle.color = normalizeCssColor(tag.value);
      }
      break;
    case "opacity":
      if (tag.value) {
        const opacity = parseFloat(tag.value);
        if (!isNaN(opacity)) {
          newStyle.opacity = Math.max(0, Math.min(100, opacity));
        }
      }
      break;
    case "hide":
      newStyle.visible = false;
      break;
    case "background":
      if (tag.value) {
        newStyle.background = normalizeCssColor(tag.value);
      }
      break;
    case "offsetx":
      if (tag.value) {
        newStyle.offsetX = parseFloat(tag.value) || 0;
      }
      break;
    case "offsety":
      if (tag.value) {
        const value = tag.value;
        if (value.endsWith("%")) {
          // Store percentage value, will be resolved during layout
          newStyle.offsetY = parseFloat(value) / 100;
          newStyle.offsetYIsPercentage = true;
        } else {
          newStyle.offsetY = parseFloat(value) || 0;
          newStyle.offsetYIsPercentage = false;
        }
      }
      break;
    case "stroke":
      newStyle.stroke = true;
      break;
    case "outline":
      if (tag.value) {
        newStyle.outline = normalizeCssColor(tag.value);
      }
      break;
    case "outlineback":
      if (tag.value) {
        newStyle.outlineBack = normalizeCssColor(tag.value);
      }
      break;
    case "lineThickness":
      if (tag.value) {
        const thickness = parseFloat(tag.value);
        if (!isNaN(thickness)) {
          newStyle.lineThickness = Math.max(0.01, Math.min(1, thickness));
        }
      }
      break;
  }

  return newStyle;
}

export function buildFontString(style: TextStyleState, scale: number = 1): string {
  const weight = style.bold ? "bold" : "normal";
  const styleStr = style.italic ? "italic" : "normal";
  return `${styleStr} ${weight} ${style.fontSize * scale}px ${style.fontFamily}`;
}
