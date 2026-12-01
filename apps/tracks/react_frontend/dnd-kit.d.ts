// @dnd-kit/core's types name the global JSX namespace, which React 19 no longer declares.
import type { JSX as ReactJSX } from 'react';

declare global {
  namespace JSX {
    type Element = ReactJSX.Element;
    type IntrinsicElements = ReactJSX.IntrinsicElements;
  }
}
export {};
