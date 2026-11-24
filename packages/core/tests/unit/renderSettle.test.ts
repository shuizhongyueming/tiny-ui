import { describe, expect, it, vi } from "vitest";
import { createManualRenderSettle } from "../../src/utils/renderSettle";

function harness(draw = vi.fn(), waitForIdle?: boolean) {
  const queue: Array<{ id: number; callback: () => void }> = [];
  const cancel = vi.fn();
  let nextId = 0;
  const settle = createManualRenderSettle({
    draw,
    requestFrame: (callback) => {
      const id = ++nextId;
      queue.push({ id, callback });
      return id;
    },
    cancelFrame: cancel,
    waitForIdle,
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
    const h = harness();
    h.settle.request(0);
    h.settle.request(-1);
    expect(h.queue).toHaveLength(0);
    expect(h.draw).not.toHaveBeenCalled();
  });

  it("每次请求只补指定帧数，结束即停", () => {
    const h = harness();
    h.settle.request(3);
    expect(h.queue).toHaveLength(1);

    // 第一个宿主帧只确认渲染已停止。
    h.flush();
    expect(h.draw).not.toHaveBeenCalled();
    expect(h.queue).toHaveLength(1);

    h.flush();
    expect(h.draw).toHaveBeenCalledTimes(1);
    h.flush();
    h.flush();
    expect(h.draw).toHaveBeenCalledTimes(3);
    expect(h.queue).toHaveLength(0);
  });

  it("快照模式不多等一个空闲宿主帧", () => {
    const h = harness(vi.fn(), false);
    h.settle.request(2);
    h.flush();
    expect(h.draw).toHaveBeenCalledTimes(1);
    h.flush();
    expect(h.draw).toHaveBeenCalledTimes(2);
    expect(h.queue).toHaveLength(0);
  });

  it("新请求替换预算，不叠加 RAF", () => {
    const h = harness();
    h.settle.request(4);
    h.flush();
    h.settle.request(2);
    expect(h.queue).toHaveLength(1);

    h.flush();
    h.flush();
    h.flush();
    h.flush();
    expect(h.draw).toHaveBeenCalledTimes(2);
    expect(h.queue).toHaveLength(0);
  });

  it("取消后丢弃已排队帧，可重新请求", () => {
    const h = harness();
    h.settle.request(3);
    h.settle.cancel();
    expect(h.cancel).toHaveBeenCalledTimes(1);

    h.flush();
    expect(h.draw).not.toHaveBeenCalled();

    h.settle.request(2);
    h.flush();
    h.flush();
    expect(h.draw).toHaveBeenCalledTimes(1);
  });

  it("取消后旧回调不能干扰新链", () => {
    const h = harness();
    h.settle.request(3);
    const oldFrame = h.queue.shift()!;
    h.settle.cancel();
    h.settle.request(2);
    expect(h.queue).toHaveLength(1);

    // 模拟宿主没有真正取消旧 RAF，手工触发旧回调。
    oldFrame.callback();
    expect(h.queue).toHaveLength(1);
    expect(h.draw).not.toHaveBeenCalled();

    h.flush();
    expect(h.draw).not.toHaveBeenCalled();
    h.flush();
    h.flush();
    expect(h.draw).toHaveBeenCalledTimes(2);
    expect(h.queue).toHaveLength(0);
  });

  it("绘制异常立即停止并上报", () => {
    const onError = vi.fn();
    const draw = vi.fn(() => {
      throw new Error("boom");
    });
    const queue: Array<() => void> = [];
    const settle = createManualRenderSettle({
      draw,
      requestFrame: (callback) => {
        queue.push(callback);
        return 1;
      },
      onError,
    });

    settle.request(4);
    queue.shift()?.();
    queue.shift()?.();
    expect(queue).toHaveLength(0);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
