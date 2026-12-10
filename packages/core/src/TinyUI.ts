import { Bitmap } from "./Bitmap";
import { Text, normalizeTextResolution, type TextResolution } from "./Text";
import { Container } from "./Container";
import { Row } from "./Row";
import { Column } from "./Column";
import { DisplayObject } from "./DisplayObject";
import { Graphics } from "./Graphics";
import { isDiagnosticsEnabled, setDiagnosticsEnabled } from "./utils/diagnostics";
import { type CreateGraphicsOptions, normalizeGraphicsOptions } from "./utils/graphicsOptions";
import { type Size, type Color, type EventName } from "./type";
import { EventManager, TouchEventListeningHandler } from "./utils/EventManager";
import { Matrix } from "./utils/Matrix";
import { ShaderManager } from "./utils/ShaderManager";
import {
  TextureManager,
  type ImageTextureOptions,
  type PixelTextureOptions,
} from "./utils/TextureManager";
import { GLState } from "./utils/GLState";
import { layoutRow, layoutColumn, type RowLayoutOptions } from "./utils/layout";
import { createManualRenderSettle, type ManualRenderSettle } from "./utils/renderSettle";
import { createRenderFrequencyGuard, type RenderFrequencyGuard } from "./utils/renderGuard";

type CachedGeometry = {
  position: WebGLBuffer;
  color: WebGLBuffer;
  index: WebGLBuffer;
  /** 顶点数可能超过 4，不能复用全局 quad 的 texCoord 缓冲。 */
  texCoord: WebGLBuffer;
  count: number;
};

type AttribSnapshot = {
  index: number;
  enabled: boolean;
  buffer: WebGLBuffer | null;
  size: number;
  type: number;
  normalized: boolean;
  stride: number;
  offset: number;
  current: Float32Array;
};

// WebGL基础着色器
const VERTEX_SHADER_SOURCE = `
attribute vec2 a_position;
attribute vec2 a_texCoord;
attribute vec4 a_color;
uniform mat3 u_matrix;
uniform vec2 u_resolution;
uniform vec4 u_tint;
uniform vec2 u_uvScale;
varying vec2 v_texCoord;
varying vec4 v_color;

void main() {
  // 应用模型变换
  vec3 position = u_matrix * vec3(a_position, 1.0);

  // 将像素坐标转换为 0.0 到 1.0
  vec2 zeroToOne = position.xy / u_resolution;

  // 将 0->1 转换为 0->2
  vec2 zeroToTwo = zeroToOne * 2.0;

  // 将 0->2 转换为 -1->+1 (裁剪空间)
  vec2 clipSpace = zeroToTwo - 1.0;

  // WebGL中y轴向上，而屏幕坐标y轴向下，所以需要翻转y轴
  gl_Position = vec4(clipSpace * vec2(1, -1), 0, 1);

  v_texCoord = a_texCoord * u_uvScale;
  v_color = a_color * u_tint;
}
`;

const FRAGMENT_SHADER_SOURCE = `
precision mediump float;

uniform sampler2D u_image;
uniform bool u_useTexture;
uniform bool u_passthrough;

varying vec2 v_texCoord;
varying vec4 v_color;

void main() {
  if (u_useTexture) {
    vec4 texColor = texture2D(u_image, v_texCoord);
    if (u_passthrough) {
      // 快照来自已预乘的默认 framebuffer，必须原样写回，不能再次预乘或混合。
      gl_FragColor = texColor;
    } else {
      // 适当处理透明度
      vec4 color = texColor * v_color;
      // 预乘 alpha：RGB 乘以 alpha，保持 alpha 不变
      gl_FragColor = vec4(color.rgb * color.a, color.a);
      // 确保完全透明的像素被正确处理
      if (gl_FragColor.a < 0.01) {
        discard;
      }
    }
  } else {
    // 预乘 alpha：RGB 乘以 alpha，保持 alpha 不变
    gl_FragColor = vec4(v_color.rgb * v_color.a, v_color.a);
    // 同样处理纯色的透明度
    if (gl_FragColor.a < 0.01) {
      discard;
    }
  }
}
`;

interface TinyUIOption {
  handleTouchEventListening?: TouchEventListeningHandler;
  glState?: GLState;
  /**
   * 是否由 TinyUI 按 `clientWidth * devicePixelRatio` 改写 canvas 尺寸。
   * 默认 true（独立使用时的行为）。与引擎共用 canvas 时必须传 false：
   * 引擎自己管理 pixelRatio（如自适应质量），TinyUI 再改一次会让两者分辨率脱节。
   */
  manageCanvasSize?: boolean;
  /**
   * 手动渲染停止后额外重画的帧数。默认 0（关闭）。
   * 只对独占最终帧、关闭 autoRender 的实例设置。某些宿主在停止写画布后会
   * 交替呈现多个旧缓冲，需要连续写满交换链才能稳定。核心会自动等待一个
   * 空闲宿主帧，再补画同一场景；补绘不执行 tick 或资源任务。
   */
  manualRenderSettleFrames?: number;
  /**
   * 手动渲染后的补绘改为重复最后一帧快照。默认 false。
   * 与 `manualRenderSettleFrames` 一起使用，只适用于独占默认画布最终帧、
   * 关闭 autoRender 的实例。正常 render 后保存默认 framebuffer；后续补绘
   * 只画一个全屏四边形，不遍历场景树，也不执行 tick 或资源任务。
   * 用于 vivo 等宿主在快速交互时空闲帧重新呈现旧画面的场景。
   */
  repeatLastFrameDuringInteraction?: boolean;
  /**
   * 是否在每次 render 前后保存并恢复外部引擎的 WebGL 状态。默认 true。
   * 与 3D 引擎共享画布时必须保持 true；TinyUI 独占画布时可设为 false，
   * 跳过 GLState 包装与每帧 24 次同步 `getVertexAttrib` 查询，避免移动 GPU 管线停顿。
   */
  preserveGLState?: boolean;
  /**
   * 文本离屏光栅化倍率策略。默认 `"auto"`：
   * 按 Text 渲染时相对帧缓冲的世界缩放倍率自动在 1×/2× 间切换，
   * 自动兼容 Native 预乘 DPR（devicePixelRatio === 1）及 Web Retina；
   * 传入正整数（如 1 / 2）可强制固定倍率。
   */
  textResolution?: TextResolution;
}



const TINY_UI_OPTION_KEYS = [
  "handleTouchEventListening",
  "glState",
  "manageCanvasSize",
  "manualRenderSettleFrames",
  "repeatLastFrameDuringInteraction",
  "preserveGLState",
  "textResolution",
] as const;

type TinyUIConstructorSecondArg = WebGLContextAttributes & TinyUIOption;

function splitConstructorOptions(
  secondArg: TinyUIConstructorSecondArg = {},
  fourthArg: TinyUIOption = {},
): { contextAttrs: WebGLContextAttributes; option: TinyUIOption } {
  const contextAttrs: Record<string, unknown> = {};
  const mergedOption: Record<string, unknown> = {};
  const optionKeySet = new Set<string>(TINY_UI_OPTION_KEYS);

  for (const [key, value] of Object.entries(secondArg || {})) {
    if (optionKeySet.has(key)) {
      if (value !== undefined) {
        mergedOption[key] = value;
      }
    } else {
      contextAttrs[key] = value;
    }
  }

  for (const [key, value] of Object.entries(fourthArg || {})) {
    if (value !== undefined) {
      mergedOption[key] = value;
    }
  }

  return {
    contextAttrs: contextAttrs as WebGLContextAttributes,
    option: mergedOption as TinyUIOption,
  };
}

class TinyUI {
  static GLState = GLState;
  /** 水平流式排版（见 utils/layout.ts）。静态形式方便在只有节点的场景里直接调用。 */
  static layoutRow = layoutRow;
  /** 垂直流式排版。 */
  static layoutColumn = layoutColumn;

  /**
   * 开发诊断开关。
   *
   * 只控制「说不说」，不影响校验与拒绝 —— 非法几何参数在任何构建下都会被丢弃。
   * 默认：`NODE_ENV === "production"` 时关闭。生产构建可显式 `TinyUI.debug = false`。
   */
  static set debug(enabled: boolean | undefined) {
    setDiagnosticsEnabled(enabled);
  }

  static get debug(): boolean {
    return isDiagnosticsEnabled();
  }

  /** 实例形式：`app.layoutRow(container, [a, b], { gap: 8, align: "baseline" })`。 */
  layoutRow(container: DisplayObject, children: DisplayObject[], options?: Parameters<typeof layoutRow>[2]) {
    return layoutRow(container, children, options);
  }

  layoutColumn(container: DisplayObject, children: DisplayObject[], options?: Parameters<typeof layoutColumn>[2]) {
    return layoutColumn(container, children, options);
  }
  canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext;
  contextOptions: WebGLContextAttributes;

  // 状态管理
  private glState: GLState | null = null;
  private _preserveGLState: boolean = true;
  private _vaoExt: OES_vertex_array_object | null | undefined = undefined;

  // 管理器
  shaderManager: ShaderManager;
  textureManager: TextureManager;
  eventManager: EventManager;

  // 着色器程序
  public shaderProgram: WebGLProgram;

  // 着色器变量位置
  private positionLocation: number;
  private texCoordLocation: number;
  private colorLocation: number;
  private matrixLocation: WebGLUniformLocation | null;
  private resolutionLocation: WebGLUniformLocation | null; // 新增
  _imageLocation: WebGLUniformLocation | null;
  _useTextureLocation: WebGLUniformLocation | null;
  private _tintLocation: WebGLUniformLocation | null;
  private _uvScaleLocation: WebGLUniformLocation | null;
  private _passthroughLocation: WebGLUniformLocation | null;

  // 缓冲区
  private positionBuffer: WebGLBuffer;
  private texCoordBuffer: WebGLBuffer;
  private colorBuffer: WebGLBuffer;
  private indexBuffer: WebGLBuffer;
  // 单位四边形：位置/纹理坐标/白色顶点色/索引都只上传一次。
  private quadPositionBuffer: WebGLBuffer;
  private quadTexCoordBuffer: WebGLBuffer;
  private quadColorBuffer: WebGLBuffer;
  private quadIndexBuffer: WebGLBuffer;
  // Graphics 的每条绘制命令只上传一次几何；之后每帧只改 uniform 透明度。
  private _geometryCache = new WeakMap<object, CachedGeometry>();
  private _geometryBuffers: CachedGeometry[] = [];

  // 视口大小
  private viewportWidth: number;
  private viewportHeight: number;

  // 当前变换矩阵
  private currentMatrix: Matrix = new Matrix();

  // 根容器
  root: Container;

  private _glTasks: Array<() => void> = [];
  private _glSafeDepth: number = 0;
  private _renderGuard: RenderFrequencyGuard = createRenderFrequencyGuard(this);
  private _textRenderWarmupNode: Text | null = null;

  // tick 机制
  private _tickCallbacks: Array<(delta: number) => void> = [];
  private _lastTickTime: number = 0;
  private _autoRender: boolean = false;
  private _isTickLoopRunning: boolean = false;
  private _rafId: number | null = null;
  private _manualRenderSettle: ManualRenderSettle | null = null;
  private _manualRenderSettleFrames = 0;
  private _repeatLastFrameDuringInteraction = false;
  private _lastFrameTexture: WebGLTexture | null = null;
  private _lastFrameTextureWidth = 0;
  private _lastFrameTextureHeight = 0;
  private _lastFrameValid = false;
  private _lastFrameFailed = false;
  private _lastFrameCopyChecked = false;
  private _maxTextureSize = 0;
  private _textResolution: TextResolution = "auto";

  get textResolution(): TextResolution {
    return this._textResolution;
  }

  set textResolution(value: TextResolution) {
    this._textResolution = normalizeTextResolution(value);
  }

  constructor(
    canvas: HTMLCanvasElement,
    glContextArrtibutes: TinyUIConstructorSecondArg = {},
    contextId: "webgl" | "webgl2" = "webgl",
    option: TinyUIOption = {},
  ) {
    this.canvas = canvas;

    // 兼容两种传参：
    // 1) new TinyUI(canvas, attrs, contextId, option)（原有 4 参数写法）
    // 2) new TinyUI(canvas, { manageCanvasSize: false, preserveGLState: true })（第 2 参数直接传 TinyUIOption）
    const resolved = splitConstructorOptions(glContextArrtibutes, option);
    const resolvedAttrs = resolved.contextAttrs;
    const resolvedOption = resolved.option;

    // 创建WebGL上下文
    this.contextOptions = resolvedAttrs;

    this.gl = canvas.getContext(
      contextId,
      resolvedAttrs,
    ) as WebGLRenderingContext;

    // 与引擎共存时，context 可能已经由引擎按另一个版本创建过。
    // 同一个 canvas 再次申请另一版本会得到 null，这里自动换一个版本重试，
    // 避免调用方必须自己判断当前 canvas 已经绑定了哪个版本的 context。
    if (!this.gl) {
      const fallbackContextId = contextId === "webgl2" ? "webgl" : "webgl2";
      this.gl = canvas.getContext(
        fallbackContextId,
        resolvedAttrs,
      ) as unknown as WebGLRenderingContext;
    }

    if (!this.gl) {
      throw new Error("WebGL not supported");
    }

    this._preserveGLState = resolvedOption.preserveGLState !== false;
    this._textResolution = normalizeTextResolution(resolvedOption.textResolution);
    if (this._preserveGLState) {
      if (resolvedOption.glState) {
        this.glState = resolvedOption.glState;
      } else {
        this.glState = new GLState(this.gl);
      }
      this.glState.install();
    }

    // 初始化管理器
    this.shaderManager = new ShaderManager(this.gl);
    this.textureManager = new TextureManager(this.gl, this);
    this.eventManager = new EventManager(this, resolvedOption);

    // 构造期可能会编译 shader、上传 quadIndexBuffer 并在已渲染过的 3D 画布上预热 Text。
    // 在 preserveGLState 模式下必须包裹在 stash/unbindVAO/restore 中，防止污染宿主 VAO 与 GL 状态。
    if (this._preserveGLState) {
      this.stashGLState();
      this._unbindVAO();
    }
    try {
      // 初始化着色器
      this.initShaders();

      // 初始化缓冲区
      this.initBuffers();

      // 设置基本WebGL状态
      // 注意：片段着色器已输出预乘 alpha 的颜色，所以 blendFunc 固定为 (ONE, ONE_MINUS_SRC_ALPHA)
      this.gl.enable(this.gl.BLEND);
      this.gl.blendFunc(this.gl.ONE, this.gl.ONE_MINUS_SRC_ALPHA);

      // 创建根容器
      this.root = new Container(this, "RootContainer");
      /* 根容器铺满画布、从左上角起算 —— 这是定位意图，用 pivot。 */
      this.root.pivotX = 0;
      this.root.pivotY = 0;
      // 某些宿主环境（已在 Honor + Laya 共存链路中验证）首个真实 Text
      // 会出现异常缩放/渲染不稳定。这里提前插入一个屏幕外 Text，
      // 让文本纹理上传和首个 Text draw 的冷启动成本先被消费掉。
      // 这不是无意义节点，不要轻易删除；如果要调整，必须先在真机回归。
      this._installTextRenderWarmup();

      if (resolvedOption.manageCanvasSize !== false) {
        const displayWidth = this.canvas.clientWidth * window.devicePixelRatio;
        const displayHeight = this.canvas.clientHeight * window.devicePixelRatio;
        this.canvas.width = displayWidth;
        this.canvas.height = displayHeight;
      }

      // 设置视口尺寸
      this.updateViewport();
    } finally {
      if (this._preserveGLState) {
        this.restoreGLState();
      }
    }

    const settleFrames = resolvedOption.manualRenderSettleFrames ?? 0;
    this._repeatLastFrameDuringInteraction = resolvedOption.repeatLastFrameDuringInteraction === true;
    if (this._repeatLastFrameDuringInteraction && resolvedOption.glState) {
      console.warn("[TinyUI] repeatLastFrameDuringInteraction requires an exclusive canvas");
    }
    this._manualRenderSettleFrames = Number.isFinite(settleFrames) ? Math.max(0, Math.floor(settleFrames)) : 0;
    if (this._repeatLastFrameDuringInteraction && this._manualRenderSettleFrames <= 0) {
      console.warn("[TinyUI] repeatLastFrameDuringInteraction requires manualRenderSettleFrames > 0");
    }
    if (this._manualRenderSettleFrames > 0) {
      this._manualRenderSettle = createManualRenderSettle({
        draw: () => this._drawCompletedScene(),
        waitForIdle: !this._repeatLastFrameDuringInteraction,
        requestFrame: (callback) => requestAnimationFrame(callback),
        cancelFrame: (id) => cancelAnimationFrame(id as number),
      });
    }
  }

  private updateViewport(patch = false) {
    // 获取canvas的显示尺寸
    let displayWidth: number;
    let displayHeight: number;

    // if (!patch) {
    //   displayWidth = this.canvas.clientWidth * window.devicePixelRatio;
    //   displayHeight = this.canvas.clientHeight * window.devicePixelRatio;
    //   // 更新canvas的绘图缓冲区尺寸以匹配显示尺寸
    //   if (
    //     this.canvas.width !== displayWidth ||
    //     this.canvas.height !== displayHeight
    //   ) {
    //     this.canvas.width = displayWidth;
    //     this.canvas.height = displayHeight;
    //   }
    // } else {
    //   displayWidth = this.canvas.width;
    //   displayHeight = this.canvas.height;
    // }

    displayWidth = this.canvas.width;
    displayHeight = this.canvas.height;

    this.root.width = displayWidth;
    this.root.height = displayHeight;

    this.viewportWidth = this.canvas.width;
    this.viewportHeight = this.canvas.height;
  }

  get stageWidth() {
    return this.viewportWidth;
  }

  get stageHeight() {
    return this.viewportHeight;
  }

  get stageSize(): Size {
    return { width: this.stageWidth, height: this.stageHeight };
  }

  private initShaders() {
    // 创建着色器程序
    this.shaderProgram = this.shaderManager.createProgram(
      VERTEX_SHADER_SOURCE,
      FRAGMENT_SHADER_SOURCE,
    );

    // 获取着色器变量位置
    this.positionLocation = this.gl.getAttribLocation(
      this.shaderProgram,
      "a_position",
    );
    this.texCoordLocation = this.gl.getAttribLocation(
      this.shaderProgram,
      "a_texCoord",
    );
    this.colorLocation = this.gl.getAttribLocation(
      this.shaderProgram,
      "a_color",
    );

    this.matrixLocation = this.gl.getUniformLocation(
      this.shaderProgram,
      "u_matrix",
    );
    this.resolutionLocation = this.gl.getUniformLocation(
      this.shaderProgram,
      "u_resolution",
    );

    this._imageLocation = this.gl.getUniformLocation(
      this.shaderProgram,
      "u_image",
    );
    this._useTextureLocation = this.gl.getUniformLocation(
      this.shaderProgram,
      "u_useTexture",
    );
    this._tintLocation = this.gl.getUniformLocation(
      this.shaderProgram,
      "u_tint",
    );
    this._uvScaleLocation = this.gl.getUniformLocation(
      this.shaderProgram,
      "u_uvScale",
    );
    this._passthroughLocation = this.gl.getUniformLocation(
      this.shaderProgram,
      "u_passthrough",
    );

    // 使用着色器程序
    this.gl.useProgram(this.shaderProgram);
  }

  private _unbindVAO(): void {
    const gl = this.gl as any;
    if (typeof gl.bindVertexArray === "function") {
      gl.bindVertexArray(null);
    } else {
      if (this._vaoExt === undefined) {
        this._vaoExt = gl.getExtension("OES_vertex_array_object") || null;
      }
      if (this._vaoExt) {
        this._vaoExt.bindVertexArrayOES(null);
      }
    }
  }

  private initBuffers() {
    // 先解绑宿主 VAO，防止绑定 ELEMENT_ARRAY_BUFFER 改写宿主当前 VAO 的索引缓冲。
    this._unbindVAO();

    // 创建缓冲区
    this.positionBuffer = this.gl.createBuffer();
    this.texCoordBuffer = this.gl.createBuffer();
    this.colorBuffer = this.gl.createBuffer();
    this.indexBuffer = this.gl.createBuffer();
    this.quadPositionBuffer = this.gl.createBuffer();
    this.quadTexCoordBuffer = this.gl.createBuffer();
    this.quadColorBuffer = this.gl.createBuffer();
    this.quadIndexBuffer = this.gl.createBuffer();

    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadPositionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadTexCoordBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadColorBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.quadIndexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);
  }

  private snapshotAttribs(indices: number[]): AttribSnapshot[] {
    const gl = this.gl;
    return indices.map((index) => {
      const enabled = gl.getVertexAttrib(index, gl.VERTEX_ATTRIB_ARRAY_ENABLED);
      const buffer = gl.getVertexAttrib(
        index,
        gl.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING,
      ) as WebGLBuffer | null;
      const size = gl.getVertexAttrib(
        index,
        gl.VERTEX_ATTRIB_ARRAY_SIZE,
      ) as number;
      const type = gl.getVertexAttrib(
        index,
        gl.VERTEX_ATTRIB_ARRAY_TYPE,
      ) as number;
      const normalized = gl.getVertexAttrib(
        index,
        gl.VERTEX_ATTRIB_ARRAY_NORMALIZED,
      ) as boolean;
      const stride = gl.getVertexAttrib(
        index,
        gl.VERTEX_ATTRIB_ARRAY_STRIDE,
      ) as number;
      const offset = gl.getVertexAttribOffset(
        index,
        gl.VERTEX_ATTRIB_ARRAY_POINTER,
      ) as number;
      const current = gl.getVertexAttrib(
        index,
        gl.CURRENT_VERTEX_ATTRIB,
      ) as Float32Array;

      return {
        index,
        enabled: !!enabled,
        buffer,
        size,
        type,
        normalized: !!normalized,
        stride,
        offset,
        current,
      };
    });
  }

  private restoreAttribs(states: AttribSnapshot[]) {
    const gl = this.gl;
    for (const state of states) {
      if (state.enabled) {
        gl.bindBuffer(gl.ARRAY_BUFFER, state.buffer);
        gl.enableVertexAttribArray(state.index);
        gl.vertexAttribPointer(
          state.index,
          state.size,
          state.type,
          state.normalized,
          state.stride,
          state.offset,
        );
      } else {
        gl.disableVertexAttribArray(state.index);
        if (state.current) {
          gl.vertexAttrib4fv(state.index, state.current);
        }
      }
    }
  }

  private getManagedAttribIndices(): number[] {
    return [this.positionLocation, this.texCoordLocation, this.colorLocation].filter(
      (index) => index !== -1,
    );
  }

  private withManagedGLState(renderFn: () => void, runTasks: boolean = true) {
    if (!this._preserveGLState) {
      if (runTasks) {
        this._executeTicks();
        this._flushGLTasks();
      }
      renderFn();
      return;
    }

    this.stashGLState();
    // 必须先解绑宿主 VAO，再快照默认 VAO 的顶点属性指针并执行渲染：
    // 1) 避免 snapshotAttribs 读到宿主 VAO、restoreAttribs 反向写坏宿主 VAO；
    // 2) 避免任意 ELEMENT_ARRAY_BUFFER 绑定（如首次上传 Graphics 索引缓冲）污染宿主 VAO。
    this._unbindVAO();
    const attribSnapshot = this.snapshotAttribs(this.getManagedAttribIndices());
    try {
      if (runTasks) {
        this._executeTicks();
        this._flushGLTasks();
      }
      renderFn();
    } finally {
      this._unbindVAO();
      this.restoreAttribs(attribSnapshot);
      this.restoreGLState();
    }
  }

  private applyRenderState() {
    const gl = this.gl;

    // 显式设置 UI 需要的基础状态，避免继承 3D 引擎留下的状态。
    // PlayCanvas 会启用背面剔除；TinyUI 的屏幕四边形在当前顶点顺序下会被直接剔除。
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.SCISSOR_TEST);
    this._currentScissor = { enabled: false, x: 0, y: 0, width: 0, height: 0 };
    this._scissorStateStack.length = 0;
    gl.depthMask(false);
    gl.colorMask(true, true, true, true);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.viewport(0, 0, this.viewportWidth, this.viewportHeight);
    this.applyShaderUniformState();
  }

  public applyShaderUniformState(matrix?: Matrix): void {
    const gl = this.gl;
    gl.useProgram(this.shaderProgram);
    gl.uniform2f(
      this.resolutionLocation,
      this.viewportWidth,
      this.viewportHeight,
    );

    if (matrix) {
      gl.uniformMatrix3fv(this.matrixLocation, false, matrix.toArray());
    }
  }

  render(patch: boolean = false) {
    this.updateViewport(patch);

    this._glSafeDepth++;
    this._renderGuard.onRenderStart(patch, this._glSafeDepth);
    try {
      this.withManagedGLState(() => {
        this._drawScene(patch);
        // 在同一次 GL safe section 内直接捕获快照，避免二次 snapshotAttribs/restoreGLState。
        if (
          !patch &&
          !this._autoRender &&
          this._repeatLastFrameDuringInteraction &&
          this._manualRenderSettle &&
          this._glSafeDepth === 1
        ) {
          this._captureLastFrame();
        }
      });
    } finally {
      this._renderGuard.onRenderEnd(this._glSafeDepth);
      this._glSafeDepth--;
    }

    // 每次手动渲染都重新计时。连续渲染期间只排队、不补画；画面停止变化后
    // 才由调度器写满交换链。页面不需要知道自己的动画何时结束。
    if (patch) {
      // patch 帧改变了最终画面，但本实现只快照完整帧；旧快照必须立即失效，
      // 否则补绘会把 patch 之前的整帧盖回来。
      this._lastFrameValid = false;
      if (this._repeatLastFrameDuringInteraction) {
        this._manualRenderSettle?.cancel();
      } else if (!this._autoRender) {
        this._manualRenderSettle?.request(this._manualRenderSettleFrames);
      }
    } else if (!this._autoRender) {
      this._manualRenderSettle?.request(this._manualRenderSettleFrames);
    }
  }

  /** 保存刚完成的默认 framebuffer，供后续轻量补绘使用。 */
  private _captureLastFrame() {
    // 只允许在最外层完整帧结束后捕获，避免 tick 内的嵌套 render 保存半成品。
    if (this._glSafeDepth > 1) return;
    const width = this.canvas.width;
    const height = this.canvas.height;
    if (width <= 0 || height <= 0 || this._lastFrameFailed) return;
    const gl = this.gl;
    if (gl.isContextLost()) return;
    if (this._maxTextureSize <= 0) {
      this._maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    }
    if (width > this._maxTextureSize || height > this._maxTextureSize) {
      this._lastFrameFailed = true;
      this._lastFrameValid = false;
      console.warn("[TinyUI] repeatLastFrameDuringInteraction disabled: canvas exceeds MAX_TEXTURE_SIZE");
      return;
    }
    // 快照与重放都只支持默认 framebuffer；共享引擎可能绑定 FBO，需回退完整绘制。
    if (this._preserveGLState && gl.getParameter(gl.FRAMEBUFFER_BINDING) !== null) {
      this._lastFrameValid = false;
      return;
    }

    const doCapture = () => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.activeTexture(gl.TEXTURE0);
      if (!this._lastFrameTexture) this._lastFrameTexture = gl.createTexture();
      if (!this._lastFrameTexture) return;
      gl.bindTexture(gl.TEXTURE_2D, this._lastFrameTexture);
      const resized = this._lastFrameTextureWidth !== width || this._lastFrameTextureHeight !== height;
      if (resized) {
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        // 先清空历史错误，确保后面读到的是本次分配的结果。
        for (let i = 0; i < 8; i++) {
          if (gl.getError() === gl.NO_ERROR) break;
        }
        const format = gl.getContextAttributes()?.alpha === false ? gl.RGB : gl.RGBA;
        gl.texImage2D(gl.TEXTURE_2D, 0, format, width, height, 0, format, gl.UNSIGNED_BYTE, null);
        const allocError = gl.getError();
        if (allocError !== gl.NO_ERROR) {
          this._lastFrameFailed = true;
          this._lastFrameValid = false;
          this._lastFrameCopyChecked = false;
          this._lastFrameTextureWidth = 0;
          this._lastFrameTextureHeight = 0;
          this._releaseLastFrame();
          console.warn("[TinyUI] repeatLastFrameDuringInteraction disabled: texture allocation failed", allocError);
          return;
        }
        this._lastFrameTextureWidth = width;
        this._lastFrameTextureHeight = height;
        this._lastFrameCopyChecked = false;
      } else if (!this._lastFrameCopyChecked) {
        for (let i = 0; i < 8; i++) {
          if (gl.getError() === gl.NO_ERROR) break;
        }
      }
      gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, width, height);
      // 仅在纹理首次分配或尺寸变化后的首次复制检查 gl.getError()；
      // 稳态帧跳过每帧同步 getError，避免移动 GLES 驱动在全屏拷贝后强制管线停顿。
      if (!this._lastFrameCopyChecked) {
        const error = gl.getError();
        if (error !== gl.NO_ERROR) {
          this._lastFrameFailed = true;
          this._lastFrameValid = false;
          this._releaseLastFrame();
          console.warn("[TinyUI] repeatLastFrameDuringInteraction disabled:", error);
          return;
        }
        this._lastFrameCopyChecked = true;
      }
      this._lastFrameValid = true;
    };

    if (this._glSafeDepth === 1) {
      // 已位于 render() 的 withManagedGLState 内部，直接执行，不重复保存/恢复状态。
      doCapture();
    } else {
      this._glSafeDepth++;
      try {
        this.withManagedGLState(doCapture, false);
      } finally {
        this._glSafeDepth--;
      }
    }
  }

  /** 默认 framebuffer 的纹理坐标与屏幕 Y 方向相反，绘制时翻转。 */
  private _drawLastFrame(): boolean {
    const texture = this._lastFrameTexture;
    const width = this._lastFrameTextureWidth;
    const height = this._lastFrameTextureHeight;
    if (!this._lastFrameValid || this._lastFrameFailed || !texture) return false;
    if (!this._passthroughLocation) return false;
    if (width !== this.canvas.width || height !== this.canvas.height) return false;
    this.applyRenderState();
    const matrix = new Matrix();
    matrix.translate(0, height).scale(1, -1);
    // 快照已是预乘像素，原样写回；关闭混合避免 alpha 在多次补绘中累积。
    this.gl.disable(this.gl.BLEND);
    this._drawTexturedQuad(matrix, width, height, texture, 1, 1, 1, true);
    this.gl.enable(this.gl.BLEND);
    return true;
  }

  private _releaseLastFrame() {
    if (this._lastFrameTexture) this.gl.deleteTexture(this._lastFrameTexture);
    this._lastFrameTexture = null;
    this._lastFrameTextureWidth = 0;
    this._lastFrameTextureHeight = 0;
    this._lastFrameValid = false;
    this._lastFrameCopyChecked = false;
  }

  /** 只重画最后一次完成画面；不执行 tick、GL 任务或业务回调。 */
  private _drawCompletedScene() {
    this.updateViewport(true);
    this._glSafeDepth++;
    try {
      this.withManagedGLState(() => {
        if (this._repeatLastFrameDuringInteraction && this._drawLastFrame()) return;
        this._drawScene(false);
      }, false);
    } finally {
      this._glSafeDepth--;
    }
  }

  private _drawScene(patch: boolean) {
    const gl = this.gl;
    if (!patch) {
      // 检查 alpha 通道是否启用
      const attrs = gl.getContextAttributes();
      if (attrs && attrs.alpha) {
        // 只有在 alpha 启用时才清除为透明
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      // 如果 alpha 为 false，不清除，直接覆盖渲染
    }

    this.applyRenderState();

    // 重置当前变换矩阵
    this.currentMatrix = new Matrix();

    // 渲染整个场景树
    this._renderTree(this.root);
    this._disposeTextRenderWarmup();
  }

  private stashGLState() {
    this.glState?.snapshot();
  }

  private restoreGLState() {
    this.glState?.restore();
  }

  patchRender() {
    this.render(true);
  }

  private _installTextRenderWarmup(): void {
    if (this._textRenderWarmupNode) {
      return;
    }

    const warmupText = new Text(this, "TextWarmup");
    // 这里故意使用一个真正的 Text 节点而不是只做 texture/gl warmup。
    // 现有排查结论表明：仅预热纹理、uniform 或 canvas 2D 都不足以稳定
    // 修复 Honor + Laya 下的首个文本异常，必须让一次真实 Text render 先发生。
    warmupText.text = "预热";
    warmupText.fontSize = 32;
    warmupText.lineHeight = 48;
    warmupText.color = 0x000000;
    warmupText.alpha = 0.01;
    warmupText.x = -9999;
    warmupText.y = -9999;
    warmupText.updateTexture();
    this.root.addChild(warmupText);
    this._textRenderWarmupNode = warmupText;
  }

  private _disposeTextRenderWarmup(): void {
    if (!this._textRenderWarmupNode) {
      return;
    }

    // warmup 只需要参与首轮渲染，后续继续保留只会平白占用一次遍历和 draw。
    // 因此在首轮 render 完成后立即销毁，既保留兼容修复，也避免长期成本。
    this._textRenderWarmupNode.destroy();
    this._textRenderWarmupNode = null;
  }

  isInGLSafeSection(): boolean {
    return this._glSafeDepth > 0;
  }

  enqueueGLTask(task: () => void): void {
    if (this.isInGLSafeSection()) {
      task();
      return;
    }
    this._glTasks.push(task);
  }

  private _flushGLTasks(): void {
    // Tasks can enqueue more tasks; keep flushing until stable.
    let guard = 0;
    while (this._glTasks.length > 0) {
      if (guard++ > 1000) {
        console.warn("[TinyUI] GL task flush exceeded guard limit");
        this._glTasks.length = 0;
        return;
      }

      const tasks = this._glTasks.splice(0, this._glTasks.length);
      for (const task of tasks) {
        try {
          task();
        } catch (err) {
          console.warn("[TinyUI] GL task failed:", err);
        }
      }
    }
  }

  _renderTree(
    node: DisplayObject,
    parentMatrix: Matrix = new Matrix(),
    parentAlpha: number = 1,
  ) {
    if (!node.visible || node.alpha <= 0) return;

    // 计算当前节点的实际alpha值（自身alpha × 父级alpha）
    const actualAlpha = node.alpha * parentAlpha;

    // 直接使用DisplayObject提供的矩阵计算能力
    // 注意：不再需要手动计算nodeMatrix，而是使用node的方法
    const nodeMatrix = node.getLocalTransformMatrix();

    // 与父矩阵组合（如果有父矩阵）
    const combinedMatrix = parentMatrix.clone().multiply(nodeMatrix);

    // 设置WebGL的变换矩阵
    this.currentMatrix = combinedMatrix;
    this.gl.uniformMatrix3fv(
      this.matrixLocation,
      false,
      this.currentMatrix.toArray(),
    );

    // 临时存储原始alpha值
    const originalAlpha = node.alpha;
    // 设置实际alpha值用于渲染
    node.alpha = actualAlpha;

    // 处理裁剪区域
    let scissorEnabled = false;
    if (node.clipRect) {
      scissorEnabled = this._applyScissor(node, combinedMatrix);
    }

    // 渲染当前节点
    node.render(this.currentMatrix);

    // 如果是容器，递归渲染子节点
    if ("children" in node && Array.isArray((node as any).children)) {
      const children = (node as any).children as DisplayObject[];
      for (const child of children) {
        // 传递计算出的组合矩阵和实际alpha值给子节点
        this._renderTree(child, combinedMatrix, actualAlpha);
      }
    }

    // 恢复裁剪状态
    if (scissorEnabled) {
      this._restoreScissor();
    }

    // 恢复原始alpha值
    node.alpha = originalAlpha;
  }

  /**
   * 应用 scissor 裁剪
   * @returns 是否成功启用 scissor
   */
  private _applyScissor(node: DisplayObject, matrix: Matrix): boolean {
    if (!node.clipRect) return false;

    const gl = this.gl;
    const canvas = gl.canvas as HTMLCanvasElement;
    const dpr = window.devicePixelRatio || 1;

    // 将裁剪区域的四个角转换到屏幕坐标
    const rect = node.clipRect;
    const corners = [
      { x: rect.x, y: rect.y },
      { x: rect.x + rect.width, y: rect.y },
      { x: rect.x + rect.width, y: rect.y + rect.height },
      { x: rect.x, y: rect.y + rect.height },
    ];

    // 应用变换矩阵到裁剪区域
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const corner of corners) {
      const transformed = matrix.transformPoint(corner.x, corner.y);
      minX = Math.min(minX, transformed.x);
      minY = Math.min(minY, transformed.y);
      maxX = Math.max(maxX, transformed.x);
      maxY = Math.max(maxY, transformed.y);
    }

    // 转换为 WebGL 视口坐标（左下角原点，向上/右为正）
    // minX/minY/maxX/maxY 已经是物理像素（TinyUI 使用物理像素坐标系）
    const viewportWidth = canvas.width;
    const viewportHeight = canvas.height;

    // 直接使用物理像素坐标
    const physicalMinX = minX;
    const physicalMinY = minY;
    const physicalMaxX = maxX;
    const physicalMaxY = maxY;

    // TinyUI: 左上角为原点，Y 向下
    // WebGL scissor: 左下角为原点，Y 向上
    // 转换 Y 坐标：scissorY 是距离视口底部的距离
    const rawScissorX = Math.round(physicalMinX);
    const rawScissorY = Math.round(viewportHeight - physicalMaxY);
    const rawScissorWidth = Math.round(physicalMaxX - physicalMinX);
    const rawScissorHeight = Math.round(physicalMaxY - physicalMinY);

    // 裁剪到视口范围内（计算两个矩形的交集）
    // 视口矩形: (0, 0) 到 (viewportWidth, viewportHeight)
    // Scissor 矩形: (rawScissorX, rawScissorY) 到 (rawScissorX + rawScissorWidth, rawScissorY + rawScissorHeight)
    const intersectLeft = Math.max(0, rawScissorX);
    const intersectTop = Math.max(0, rawScissorY);
    const intersectRight = Math.min(
      viewportWidth,
      rawScissorX + rawScissorWidth,
    );
    const intersectBottom = Math.min(
      viewportHeight,
      rawScissorY + rawScissorHeight,
    );

    const scissorX = Math.round(intersectLeft);
    const scissorY = Math.round(intersectTop);
    const scissorWidth = Math.max(
      0,
      Math.round(intersectRight - intersectLeft),
    );
    const scissorHeight = Math.max(
      0,
      Math.round(intersectBottom - intersectTop),
    );

    // 确保有效范围
    if (scissorWidth <= 0 || scissorHeight <= 0) {
      return false;
    }

    // 保存当前 scissor 状态（applyRenderState 已复位，纯 JS 栈维护，避免每帧同步 GL 查询）
    this._scissorStateStack.push(this._currentScissor);
    this._currentScissor = {
      enabled: true,
      x: scissorX,
      y: scissorY,
      width: scissorWidth,
      height: scissorHeight,
    };

    // 启用 scissor
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(scissorX, scissorY, scissorWidth, scissorHeight);

    return true;
  }

  /**
   * 恢复 scissor 状态
   */
  private _scissorStateStack: Array<{ enabled: boolean; x: number; y: number; width: number; height: number }> = [];
  private _currentScissor = { enabled: false, x: 0, y: 0, width: 0, height: 0 };

  private _restoreScissor(): void {
    const gl = this.gl;
    const state = this._scissorStateStack.pop();
    if (!state) return;
    this._currentScissor = state;

    if (state.enabled) {
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(state.x, state.y, state.width, state.height);
    } else {
      gl.disable(gl.SCISSOR_TEST);
    }
  }

  _setBufferData(
    positions: number[],
    texCoords: number[],
    colors: number[],
    indices: number[],
  ) {
    const gl = this.gl;

    /* 🚨 必须先解绑 VAO。
       与引擎（three / Babylon）共用 context 时，引擎通常绑着自己的 VAO，且其顶点
       属性指针指向引擎自己的 buffer。若不解绑：
         - enableVertexAttribArray / vertexAttribPointer 会写进引擎的 VAO
         - drawElements 会按引擎 VAO 里的指针去读 TinyUI 的 element buffer
       表现为 `GL_INVALID_OPERATION: glDrawElements: Vertex buffer is not big enough`
       （实测 296 次/局，并伴随卡顿）。
       解绑后 attrib 状态落在默认 VAO 上，TinyUI 的 buffer 与指针自成一体。 */
    this._unbindVAO();

    // 位置缓冲区
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(positions), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(this.positionLocation);
    gl.vertexAttribPointer(this.positionLocation, 2, gl.FLOAT, false, 0, 0);

    // 纹理坐标缓冲区
    gl.bindBuffer(gl.ARRAY_BUFFER, this.texCoordBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(texCoords), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(this.texCoordLocation);
    gl.vertexAttribPointer(this.texCoordLocation, 2, gl.FLOAT, false, 0, 0);

    // 颜色缓冲区
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(colors), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(this.colorLocation);
    gl.vertexAttribPointer(this.colorLocation, 4, gl.FLOAT, false, 0, 0);

    // 索引缓冲区
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
    gl.bufferData(
      gl.ELEMENT_ARRAY_BUFFER,
      new Uint16Array(indices),
      gl.STATIC_DRAW,
    );

    // Graphics 逐个命令上传顶点色；这里复位共享 uniform，避免沿用上一个位图的透明度。
    gl.uniform4f(this._tintLocation, 1, 1, 1, 1);
    gl.uniform2f(this._uvScaleLocation, 1, 1);
  }

  /**
   * 用共享的单位四边形绘制一个纹理节点。
   *
   * Bitmap/Text 每帧只为每个节点上传位置、纹理坐标、顶点色和索引，在 Native 上是主要开销。
   * 这里把几何固定成单位四边形，用矩阵缩放表达节点尺寸，透明度走 uniform；
   * 纹理坐标比例走 uniform，避免每次重新上传四个缓冲区。
   */
  _drawTexturedQuad(
    matrix: Matrix,
    width: number,
    height: number,
    texture: WebGLTexture,
    alpha: number,
    uvScaleX: number = 1,
    uvScaleY: number = 1,
    passthrough: boolean = false,
  ) {
    const gl = this.gl;

    this._unbindVAO();

    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadPositionBuffer);
    gl.enableVertexAttribArray(this.positionLocation);
    gl.vertexAttribPointer(this.positionLocation, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadTexCoordBuffer);
    gl.enableVertexAttribArray(this.texCoordLocation);
    gl.vertexAttribPointer(this.texCoordLocation, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadColorBuffer);
    gl.enableVertexAttribArray(this.colorLocation);
    gl.vertexAttribPointer(this.colorLocation, 4, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.quadIndexBuffer);

    gl.uniform1i(this._useTextureLocation, 1);
    gl.uniform1i(this._passthroughLocation, passthrough ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(this._imageLocation, 0);
    gl.uniform4f(this._tintLocation, 1, 1, 1, alpha);
    gl.uniform2f(this._uvScaleLocation, uvScaleX, uvScaleY);
    gl.uniformMatrix3fv(this.matrixLocation, false, matrix.clone().scale(width, height).toArray());

    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
  }

  /** 释放某条 Graphics 命令的缓存缓冲区。 */
  _releaseCachedGeometry(key: object) {
    const cached = this._geometryCache.get(key);
    if (!cached) return;
    this.gl.deleteBuffer(cached.position);
    this.gl.deleteBuffer(cached.color);
    this.gl.deleteBuffer(cached.index);
    this.gl.deleteBuffer(cached.texCoord);
    this._geometryCache.delete(key);
    const index = this._geometryBuffers.indexOf(cached);
    if (index >= 0) this._geometryBuffers.splice(index, 1);
  }

  /**
   * 绘制不可变的图形命令。
   *
   * 几何只在首次绘制时上传；颜色里的 alpha 固定为 1，实际透明度走 u_tint。
   * 这样 Graphics 每帧的圆角矩形不再重新分配并上传四个缓冲区。
   */
  _drawCachedGeometry(
    key: object,
    positions: Float32Array,
    colors: Float32Array,
    indices: Uint16Array,
    alpha: number,
    texCoords: Float32Array,
  ) {
    const gl = this.gl;
    // 🚨 必须在首次上传 cached.index (ELEMENT_ARRAY_BUFFER) 之前解绑 VAO！
    // 在 WebGL2 中 ELEMENT_ARRAY_BUFFER 属于 VAO 状态；若先 bindBuffer 再解绑 VAO，
    // 会覆盖外部引擎当前 VAO 的索引缓冲，导致该 Graphics 销毁后引擎报 GL_INVALID_OPERATION (1282)。
    this._unbindVAO();

    let cached = this._geometryCache.get(key);
    if (!cached) {
      cached = {
        position: gl.createBuffer(),
        color: gl.createBuffer(),
        index: gl.createBuffer(),
        texCoord: gl.createBuffer(),
        count: indices.length,
      };
      gl.bindBuffer(gl.ARRAY_BUFFER, cached.position);
      gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, cached.color);
      gl.bufferData(gl.ARRAY_BUFFER, colors, gl.STATIC_DRAW);
      // 圆 / 圆角矩形的顶点数远超 4；只绑 4 顶点缓冲会让 drawElements 越界被丢弃。
      gl.bindBuffer(gl.ARRAY_BUFFER, cached.texCoord);
      gl.bufferData(gl.ARRAY_BUFFER, texCoords, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, cached.index);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
      this._geometryCache.set(key, cached);
      this._geometryBuffers.push(cached);
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, cached.position);
    gl.enableVertexAttribArray(this.positionLocation);
    gl.vertexAttribPointer(this.positionLocation, 2, gl.FLOAT, false, 0, 0);

    // 纯色图形不使用纹理，但属性仍要指向有效缓冲区。
    gl.bindBuffer(gl.ARRAY_BUFFER, cached.texCoord);
    gl.enableVertexAttribArray(this.texCoordLocation);
    gl.vertexAttribPointer(this.texCoordLocation, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, cached.color);
    gl.enableVertexAttribArray(this.colorLocation);
    gl.vertexAttribPointer(this.colorLocation, 4, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, cached.index);
    gl.uniform1i(this._useTextureLocation, 0);
    gl.uniform4f(this._tintLocation, 1, 1, 1, alpha);
    gl.uniform2f(this._uvScaleLocation, 1, 1);
    gl.drawElements(gl.TRIANGLES, cached.count, gl.UNSIGNED_SHORT, 0);
  }

  parseColor(color: string | number): Color {
    // 默认颜色
    let r = 0,
      g = 0,
      b = 0,
      a = 1;

    if (typeof color === "number") {
      // 处理数字格式: 0xff0000 或 0xff000000
      if (color <= 0xffffff) {
        // 没有 alpha 通道的格式 (0xRRGGBB)
        r = ((color >> 16) & 0xff) / 255;
        g = ((color >> 8) & 0xff) / 255;
        b = (color & 0xff) / 255;
      } else {
        // 有 alpha 通道的格式 (0xAARRGGBB)
        a = ((color >> 24) & 0xff) / 255;
        r = ((color >> 16) & 0xff) / 255;
        g = ((color >> 8) & 0xff) / 255;
        b = (color & 0xff) / 255;
      }
    } else if (typeof color === "string") {
      // 解析颜色字符串
      if (color.startsWith("#")) {
        // 十六进制颜色
        const hex = color.substring(1);
        if (hex.length === 3) {
          r = parseInt(hex[0] + hex[0], 16) / 255;
          g = parseInt(hex[1] + hex[1], 16) / 255;
          b = parseInt(hex[2] + hex[2], 16) / 255;
        } else if (hex.length === 6) {
          r = parseInt(hex.substring(0, 2), 16) / 255;
          g = parseInt(hex.substring(2, 4), 16) / 255;
          b = parseInt(hex.substring(4, 6), 16) / 255;
        } else if (hex.length === 8) {
          a = parseInt(hex.substring(0, 2), 16) / 255;
          r = parseInt(hex.substring(2, 4), 16) / 255;
          g = parseInt(hex.substring(4, 6), 16) / 255;
          b = parseInt(hex.substring(6, 8), 16) / 255;
        }
      } else if (color.startsWith("rgba")) {
        // rgba(r,g,b,a) 格式
        const rgba = color.match(/rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/);
        if (rgba) {
          r = parseInt(rgba[1]) / 255;
          g = parseInt(rgba[2]) / 255;
          b = parseInt(rgba[3]) / 255;
          a = parseFloat(rgba[4]);
        }
      } else if (color.startsWith("rgb")) {
        // rgb(r,g,b) 格式
        const rgb = color.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
        if (rgb) {
          r = parseInt(rgb[1]) / 255;
          g = parseInt(rgb[2]) / 255;
          b = parseInt(rgb[3]) / 255;
        }
      }
    }

    return { r, g, b, a };
  }

  // 加载图片并创建纹理（deferred upload，在 safe section 内完成 GL 上传）
  loadTexture(url: string): Promise<WebGLTexture> {
    return this.textureManager.loadTexture(url);
  }

  destroy() {
    const gl = this.gl;

    this._manualRenderSettle?.cancel();
    this._manualRenderSettle = null;
    this._glSafeDepth++;
    try {
      // 先冲掉销毁前排队的 GL 任务（共享 canvas 时其他方可能排了上传/删除）
      this._flushGLTasks();
      this._releaseLastFrame();

      // 先销毁节点：节点的 destroy 会再排队纹理删除任务，
      // 所以必须在 textureManager.destroy() 之前再冲一次，否则这些删除永远不执行。
      this.root.destroy();
      this._flushGLTasks();

      // 清理纹理管理器
      this.textureManager.destroy();
    } finally {
      this._glSafeDepth--;
    }

    // 删除缓冲区
    gl.deleteBuffer(this.positionBuffer);
    gl.deleteBuffer(this.texCoordBuffer);
    gl.deleteBuffer(this.colorBuffer);
    gl.deleteBuffer(this.indexBuffer);
    gl.deleteBuffer(this.quadPositionBuffer);
    gl.deleteBuffer(this.quadTexCoordBuffer);
    gl.deleteBuffer(this.quadColorBuffer);
    gl.deleteBuffer(this.quadIndexBuffer);
    for (const cached of this._geometryBuffers) {
      gl.deleteBuffer(cached.position);
      gl.deleteBuffer(cached.color);
      gl.deleteBuffer(cached.index);
      gl.deleteBuffer(cached.texCoord);
    }
    this._geometryBuffers = [];
    this._geometryCache = new WeakMap();

    // 删除着色器程序
    this.shaderManager.deleteProgram(this.shaderProgram);

    // 销毁事件管理器
    this.eventManager.destroy();

    // 恢复GL状态
      this.restoreGLState();

    // 停止 tick 循环
    this._stopTickLoop();
    this._tickCallbacks = [];
  }

  // ========== tick 机制 ==========

  /**
   * 获取当前时间戳（兼容性处理）
   * 优先使用 performance.now()，如果不存在则使用 Date.now()
   */
  private _now(): number {
    if (typeof performance !== "undefined" && performance.now) {
      return performance.now();
    }
    return Date.now();
  }

  /**
   * 计算时间差并执行所有 tick 回调
   * 包含：计算 delta、更新 _lastTickTime、执行回调
   */
  private _executeTicks(): void {
    const now = this._now();
    const delta = this._lastTickTime === 0 ? 0 : now - this._lastTickTime;
    this._lastTickTime = now;

    // 执行 tick 回调（传入计算好的 delta）
    for (let i = 0; i < this._tickCallbacks.length; i++) {
      try {
        this._tickCallbacks[i](delta);
      } catch (err) {
        console.error("[TinyUI] Tick callback error:", err);
      }
    }
  }

  /**
   * 注册 tick 回调函数
   * 纯数组操作，幂等：同一回调多次添加只会注册一次
   * 注意：需要调用 setAutoRender(true) 启动 RAF 循环才能执行 tick
   */
  addTick(callback: (delta: number) => void): void {
    // 检查是否已存在（幂等）
    if (this._tickCallbacks.indexOf(callback) === -1) {
      this._tickCallbacks.push(callback);
    }
  }

  /**
   * 解绑 tick 回调函数
   * 纯数组操作，不影响 RAF 循环状态
   */
  removeTick(callback: (delta: number) => void): void {
    const index = this._tickCallbacks.indexOf(callback);
    if (index !== -1) {
      this._tickCallbacks.splice(index, 1);
    }
  }

  /**
   * 设置是否在 tick 后自动 render，并控制 RAF 循环
   * 默认 false
   * 设为 true 时启动 RAF 循环（如果尚未运行）
   * 设为 false 时停止 RAF 循环（如果正在运行）
   */
  setAutoRender(value: boolean): void {
    this._autoRender = value;
    if (value) {
      // 自动循环独占帧后，补绘会与每帧 render 叠加。
      this._manualRenderSettle?.cancel();
      this._releaseLastFrame();
      this._startTickLoop();
    } else {
      this._stopTickLoop();
    }
  }

  /**
   * 获取当前的 autoRender 状态
   */
  getAutoRender(): boolean {
    return this._autoRender;
  }

  /**
   * 启动 tick 循环（内部方法）
   */
  private _startTickLoop(): void {
    if (this._isTickLoopRunning) return;
    this._isTickLoopRunning = true;
    this._runTickLoop();
  }

  /**
   * 停止 tick 循环（内部方法）
   */
  private _stopTickLoop(): void {
    this._isTickLoopRunning = false;
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
  }

  /**
   * RAF 循环（内部方法）
   * 只触发 render，delta 计算在 render 中通过 _executeTicks 统一处理
   */
  private _runTickLoop(): void {
    if (!this._isTickLoopRunning) return;

    if (this._autoRender) {
      try {
        this.render();
      } catch (err) {
        console.error("[TinyUI] Auto render error:", err);
      }
    }

    // 继续下一帧
    this._rafId = requestAnimationFrame(() => this._runTickLoop());
  }

  async createBitmapFromUrl(url: string, options: ImageTextureOptions = {}): Promise<Bitmap> {
    const bitmap = new Bitmap(this);
    await bitmap.loadFromUrl(url, true, options);
    return bitmap;
  }
  createBitmapFromImage(image: HTMLImageElement, options: ImageTextureOptions = {}): Bitmap {
    const bitmap = new Bitmap(this);
    bitmap.loadFromImage(image, true, options);
    return bitmap;
  }
  createBitmapFromCanvas(
    canvas: HTMLCanvasElement,
    resize: boolean = true,
  ): Bitmap {
    const bitmap = new Bitmap(this);
    bitmap.loadFromCanvas(canvas, resize);
    return bitmap;
  }
  /**
   * 用像素数组创建 Bitmap（RGBA，行优先，第 0 行是图像顶部）。
   * 像素画传 `{ filter: "nearest" }`。
   */
  createBitmapFromPixels(
    rgba: Uint8Array,
    width: number,
    height: number,
    options: PixelTextureOptions & { resize?: boolean } = {},
  ): Bitmap {
    const bitmap = new Bitmap(this);
    bitmap.loadFromPixels(rgba, width, height, options);
    return bitmap;
  }
  createText(textContent: string, name?: string): Text {
    const text = new Text(this, name);
    text.text = textContent;
    return text;
  }
  createContainer(name?: string): Container {
    const container = new Container(this, name);
    return container;
  }

  createRow(name?: string, options?: RowLayoutOptions): Row {
    return new Row(this, name, options);
  }

  createColumn(name?: string, options?: RowLayoutOptions): Column {
    return new Column(this, name, options);
  }

  /**
   * 创建 Graphics。
   *
   * `origin` 决定本地坐标 `(0, 0)` 落在节点的哪个位置 —— 也就是 `anchor` 的取值。
   *
   * - `"center"`（默认）：`anchor = 0.5`，`x/y` 指节点中心。适合「放在正中」这类定位。
   * - `"topLeft"`：`anchor = 0`，`x/y` 指左上角，`drawRect(0, 0, w, h)` 就是从该点铺开。
   *   全屏遮罩、面板背景、按钮底色这类「从原点铺开」的图形用它，不需要再手写两行 anchor 补偿。
   */
  createGraphics(nameOrOptions?: string | CreateGraphicsOptions): Graphics {
    const options = normalizeGraphicsOptions(nameOrOptions);
    const graphics = new Graphics(this, options.name);
    if (options.topLeft) {
      /* 设 pivot 而不是 anchor：pivot 管「x/y 指向哪个点」，anchor 管旋转中心。
         这里只需要前者 —— 让绘制命令从左上角铺开，同时旋转仍绕盒中心。 */
      graphics.pivotX = 0;
      graphics.pivotY = 0;
    }
    return graphics;
  }

  testRender(x: number, y: number, width: number, height: number) {
    // 保存当前WebGL状态
    const currentProgram = this.gl.getParameter(this.gl.CURRENT_PROGRAM);

    // 使用我们的着色器
    this.gl.useProgram(this.shaderProgram);

    this.gl.uniform2f(
      this.resolutionLocation,
      this.canvas.width,
      this.canvas.height,
    );

    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);

    // 创建一个简单矩阵，仅包含位移
    const matrix = new Matrix().translate(x, y);
    this.gl.uniformMatrix3fv(this.matrixLocation, false, matrix.toArray());

    // 创建简单的红色矩形
    const positions = [0, 0, width, 0, width, height, 0, height];
    const texCoords = [0, 0, 1, 0, 1, 1, 0, 1];
    const colors = [
      1,
      0,
      0,
      1, // 红色
      1,
      0,
      0,
      1,
      1,
      0,
      0,
      1,
      1,
      0,
      0,
      1,
    ];
    const indices = [0, 1, 2, 0, 2, 3];

    // 设置缓冲
    this._setBufferData(positions, texCoords, colors, indices);

    // 禁用纹理
    this.gl.uniform1i(this._useTextureLocation, 0);

    // 绘制
    this.gl.drawElements(this.gl.TRIANGLES, 6, this.gl.UNSIGNED_SHORT, 0);

    // 恢复WebGL状态
    this.gl.useProgram(currentProgram);
  }
}

export = TinyUI;
