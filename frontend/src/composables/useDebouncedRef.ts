import { onScopeDispose, ref, watch, type Ref } from "vue";

export interface UseDebouncedRefOptions {
  /** 防抖延迟毫秒数，默认 300ms。 */
  delay?: number;
  /** 当源值为空字符串或纯空白时立即同步（用于清空搜索框即时复位）。默认 true。 */
  immediateOnEmpty?: boolean;
}

/**
 * 将响应式引用包装为防抖版本，并在作用域销毁时自动清理定时器。
 */
export function useDebouncedRef<T>(source: Ref<T>, options: UseDebouncedRefOptions = {}) {
  const delay = options.delay ?? 300;
  const immediateOnEmpty = options.immediateOnEmpty ?? true;
  const debounced = ref(source.value) as Ref<T>;
  let timer: ReturnType<typeof setTimeout> | null = null;

  /** 取消当前挂起的防抖同步定时器。 */
  function cancel(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  /** 立即取消定时器并同步最新值。 */
  function flush(): void {
    cancel();
    debounced.value = source.value;
  }

  watch(source, (val) => {
    if (immediateOnEmpty && typeof val === "string" && val.trim() === "") {
      cancel();
      debounced.value = val;
      return;
    }
    cancel();
    timer = setTimeout(() => {
      timer = null;
      debounced.value = source.value;
    }, delay);
  });

  onScopeDispose(cancel);

  return { debounced, cancel, flush };
}

/**
 * 为异步或高开销回调提供 300ms 防抖调度、取消与立即执行能力，并在作用域销毁时自动清理。
 */
export function useDebouncedCallback(fn: () => void, delay = 300) {
  let timer: ReturnType<typeof setTimeout> | null = null;

  /** 取消挂起的回调定时器。 */
  function cancel(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  /** 重新计时并在延迟结束后触发回调。 */
  function run(): void {
    cancel();
    timer = setTimeout(() => {
      timer = null;
      fn();
    }, delay);
  }

  /** 取消挂起定时器并立即触发一次回调。 */
  function flush(): void {
    cancel();
    fn();
  }

  onScopeDispose(cancel);

  return { run, cancel, flush };
}
