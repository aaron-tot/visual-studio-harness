import { useEffect, useRef, useState } from "react";
import {
  HTML_PREVIEW_MESSAGE_TYPE,
  HTML_PREVIEW_MIN_HEIGHT,
  HTML_PREVIEW_SANDBOX,
  clampHeight,
} from "./html-preview-srcdoc";

interface SandboxedFrameProps {
  srcDoc: string;
  title: string;
  className?: string;
}

interface HeightMessage {
  height: number;
}

function asHeightMessage(data: unknown): HeightMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const message = data as { type?: unknown; height?: unknown };
  if (message.type !== HTML_PREVIEW_MESSAGE_TYPE) return null;
  if (typeof message.height !== "number") return null;
  return { height: message.height };
}

/**
 * Opaque-origin iframe for sandboxed HTML. The document reports its content
 * height via postMessage; only messages whose source is this frame are accepted.
 */
export function SandboxedFrame({ srcDoc, title, className = "" }: SandboxedFrameProps) {
  const [height, setHeight] = useState(HTML_PREVIEW_MIN_HEIGHT);
  const frameRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const frame = frameRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      const message = asHeightMessage(event.data);
      if (!message) return;
      setHeight(clampHeight(message.height));
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  return (
    <iframe
      ref={frameRef}
      title={title}
      sandbox={HTML_PREVIEW_SANDBOX}
      srcDoc={srcDoc}
      referrerPolicy="no-referrer"
      style={{ height: `${height}px` }}
      className={`block w-full border-0 bg-zinc-950 ${className}`}
    />
  );
}
