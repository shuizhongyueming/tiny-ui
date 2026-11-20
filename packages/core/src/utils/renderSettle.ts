/**
 * 手动渲染后补齐有限帧。
 *
 * 某些宿主（已在 vivo 快游戏验证）在停止写入 WebGL 画布后会继续交替呈现
 * 多个旧缓冲。只写一帧时，旧画面仍会在后续合成中回来；连续写满交换链后
 * 才稳定。这里只负责调度，不执行任何业务 tick，也不修改场景树。
 *
 * 连续手动渲染期间不插入额外绘制：每次 request 都会更新代数，RAF 发现
 * 代数变化时只续排、不补画。只有出现一个没有任何手动渲染的宿主帧后才
 * 开始补画，因此滚动、拖动和过渡动画不会被放大成双倍绘制。
 */
export interface ManualRenderSettleOptions {
  /** 每次补绘只重画当前已完成场景，不能再次触发 request()。 */
  draw: () => void;
  requestFrame: (callback: () => void) => unknown;
  cancelFrame?: (id: unknown) => void;
  /** 每次外部渲染后需要补绘的帧数；小于 1 表示关闭。 */
  frames: number;
  onError?: (error: unknown) => void;
}

export interface ManualRenderSettle {
  /** 外部完成一次完整渲染后调用。连续调用只重置预算，不叠加任务。 */
  request(): void;
  cancel(): void;
}

export function createManualRenderSettle(options: ManualRenderSettleOptions): ManualRenderSettle {
  const frames = Number.isFinite(options.frames) ? Math.floor(options.frames) : 0;
  let remaining = 0;
  let frameId: unknown = null;
  let version = 0;
  let armed = false;

  const cancelPending = () => {
    if (frameId === null) return;
    const id = frameId;
    frameId = null;
    options.cancelFrame?.(id);
  };

  const schedule = (currentVersion: number) => {
    frameId = options.requestFrame(() => run(currentVersion));
  };

  const stop = () => {
    remaining = 0;
    armed = false;
    version += 1;
    cancelPending();
  };

  const run = (scheduledVersion: number) => {
    frameId = null;
    if (remaining <= 0) return;

    // 两次 RAF 之间又有手动渲染：说明场景仍在变化，不补画。
    if (scheduledVersion !== version) {
      armed = false;
      schedule(version);
      return;
    }

    // 先完整让出一个宿主帧，确认手动渲染真的停止，再开始补画。
    if (!armed) {
      armed = true;
      schedule(version);
      return;
    }

    remaining -= 1;
    try {
      options.draw();
    } catch (error) {
      stop();
      (options.onError ?? ((reason) => console.error("[TinyUI] Manual render settle failed:", reason)))(error);
      return;
    }

    if (remaining <= 0) return;
    schedule(version);
  };

  return {
    request() {
      if (frames <= 0) return;
      remaining = frames;
      armed = false;
      version += 1;
      if (frameId === null) schedule(version);
    },
    cancel: stop,
  };
}
