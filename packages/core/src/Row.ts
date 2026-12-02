import { FlexContainer } from "./FlexContainer";
import type TinyUI from "./TinyUI";
import { layoutRow, type RowLayoutOptions, type RowLayoutResult } from "./utils/layout";

export class Row extends FlexContainer {
  constructor(app: TinyUI, name: string = "Row", options: RowLayoutOptions = {}) {
    super(app, name, "center", options);
  }

  layout(): RowLayoutResult {
    return layoutRow(this, this.flowChildren, this.getLayoutOptions());
  }
}
