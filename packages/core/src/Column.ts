import { FlexContainer } from "./FlexContainer";
import type TinyUI from "./TinyUI";
import { layoutColumn, type RowLayoutOptions, type RowLayoutResult } from "./utils/layout";

export class Column extends FlexContainer {
  constructor(app: TinyUI, name: string = "Column", options: RowLayoutOptions = {}) {
    super(app, name, "start", options);
  }

  layout(): RowLayoutResult {
    return layoutColumn(this, this.flowChildren, this.getLayoutOptions());
  }
}
