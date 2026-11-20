import { describe, expect, it, vi } from "vitest";
import { createManualRenderSettle } from "../../src/utils/renderSettle";

function harness(frames: number, draw = vi.fn()) {
  const queue: Array<{ id: number; callback: () => void }> = [];
  const cancel = vi.fn();
  let nextId = 0;
  const settle = createManualRenderSettle({
    draw,
    frames,
    requestFrame: (callback) => {
      const id = ++nextId;
      queue.push({ id, callback });
      return id;
    },
    cancelFrame: cancel,
  });
  return {
    settle,
    draw,
    cancel,
    queue,
    flush() {
      const pending = queue.splice(0, queue.length);
      for (const frame of pending) frame.callback();
    },
  };
}

describe("createManualRenderSettle", () => {
  it("默认不调度任何帧", () => {
    const h = harness(0);
    h.settle.request();
    expect(h.queue).toHaveLength(0);
    expect(h.draw).not.toHaveBeenCalled();
  });

  it("每次请求只补指定帧数，结束即停", () => {
    const h = harness(3);
    h.settle.request();
    expect(h.queue).toHaveLength(1);

    h.flush();
    expect(h.draw).not.toHaveBeenCalled();
    h.flush();
    expect(h.draw).toHaveBeenCalledTimes(1);

    h.flush();
    h.flush();
    expect(h.draw).toHaveBeenCalledTimes(3);
    expect(h.queue).toHaveLength(0);
  });

  it("连续请求合并预算，并等待手动渲染停止", () => {
    const h = harness(3);
    h.settle.request();
    h.settle.request();
    expect(h.queue).toHaveLength(1);

    // 两次请求之间没有任何宿主帧，RAF 只续排、不补画。
    h.flush();
    expect(h.draw).not.toHaveBeenCalled();

    // 再让出一个宿主帧，确认停止后才开始补画。
    h.flush();
    h.flush();
    h.flush();
    h.flush();
    expect(h.draw).toHaveBeenCalledTimes(3);
    expect(h.queue).toHaveLength(0);
  });

  it("取消后丢弃已排队帧，可重新请求", () => {
    const h = harness(3);
    h.settle.request();
    h.settle.cancel();
    expect(h.cancel).toHaveBeenCalledTimes(1);

    h.flush();
    expect(h.draw).not.toHaveBeenCalled();

    h.settle.request();
    h.flush();
    h.flush();
    expect(h.draw).toHaveBeenCalledTimes(1);
  });

  it("绘制异常立即停止并上报", () => {
    const onError = vi.fn();
    const draw = vi.fn(() => {
      throw new Error("boom");
    });
    const h = harness(4, draw);
    const settle = createManualRenderSettle({
      draw,
      frames: 4,
      requestFrame: (callback) => {
        h.queue.push({ id: 1, callback });
        return 1;
      },
      cancelFrame: h.cancel,
      onError,
    });

    settle.request();
    h.flush();
    h.flush();
    h.flush();
    expect(draw).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(h.queue).toHaveLength(0);
  });
});
