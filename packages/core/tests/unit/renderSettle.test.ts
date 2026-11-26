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

  it("快照模式下：连续交互帧内补绘先跑、渲染后跑时，下一宿主帧不得留空洞", () => {
    const h = harness(vi.fn(), false);
    // 第 1 帧渲染请求补绘，挂到第 2 帧
    h.settle.request(3);
    // 第 2 帧：补绘回调先执行（并续排第 3 帧），随后同帧业务 render 再次 request
    h.flush();
    expect(h.draw).toHaveBeenCalledTimes(1);
    h.settle.request(3);
    // 第 3 帧：拖动停止，无新业务 render；第 3 帧必须立即补绘，不能跳过留出空帧
    h.flush();
    expect(h.draw).toHaveBeenCalledTimes(2);
    h.flush();
    expect(h.draw).toHaveBeenCalledTimes(3);
    h.flush();
    expect(h.draw).toHaveBeenCalledTimes(4);
    expect(h.queue).toHaveLength(0);
  });

  it("快照模式下：同帧业务 render 先于旧补绘回调时，旧回调被跳过且下一帧立即补绘", () => {
    const h = harness(vi.fn(), false);
    h.settle.request(2);
    // 模拟 xyx-vm：当前帧队列已快照出旧回调，cancelAnimationFrame 无法阻止它执行
    const staleInCurrentFrame = h.queue.shift()!;
    h.settle.request(2);
    staleInCurrentFrame.callback();
    expect(h.draw).not.toHaveBeenCalled();

    // 下一宿主帧立即开始补绘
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
