type RuntimeGlobal = { globalThis?: unknown }
declare const tt: RuntimeGlobal
declare const wx: RuntimeGlobal

const runtimeGlobal: RuntimeGlobal =
  typeof globalThis !== 'undefined'
    ? globalThis
    : typeof global !== 'undefined'
      ? global
      : typeof self !== 'undefined'
        ? self
        : typeof window !== 'undefined'
          ? window
          : typeof tt !== 'undefined'
            ? tt
            : typeof wx !== 'undefined'
              ? wx
              : {}

if (typeof runtimeGlobal.globalThis === 'undefined') {
  runtimeGlobal.globalThis = runtimeGlobal
}

export {}
