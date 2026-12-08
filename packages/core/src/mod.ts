export * from "./Bitmap";
export * from "./Text";
export * from "./Container";
export * from "./FlexContainer";
export * from "./Row";
export * from "./Column";
export * from "./DisplayObject";
export * from "./Graphics";
export * from "./type";
export * from "./utils/Emitter";
export * from "./utils/EventManager";
export * from "./utils/Matrix";
export * from "./utils/ShaderManager";
export * from "./utils/TextureManager";
export * from "./utils/UIEvent";
export * from "./utils/hitArea";
export * from "./utils/layout";
export * from "./utils/renderSettle";
export * from "./utils/renderGuard";

import TinyUI from "./TinyUI";
export { TinyUI };

export default TinyUI;

declare global {
  interface Window {
    TinyUI: TinyUI;
  }
}
