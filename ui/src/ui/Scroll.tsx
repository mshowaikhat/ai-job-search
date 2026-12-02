import { useEffect, useRef, type ComponentPropsWithRef } from "react";

const QUIET_MS = 900;

// A box that scrolls on its own (never the page). Its thin bar shows while the pointer is over it or it is moving.
export function Scroll({ className = "", children, ref, ...rest }: ComponentPropsWithRef<"div">) {
  const own = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = own.current;
    if (!el) return;
    let timer = 0;
    const onScroll = () => {
      el.setAttribute("data-scrolling", "");
      clearTimeout(timer);
      timer = window.setTimeout(() => el.removeAttribute("data-scrolling"), QUIET_MS);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      clearTimeout(timer);
      el.removeEventListener("scroll", onScroll);
    };
  }, []);
  return (
    <div
      {...rest}
      ref={(el) => {
        own.current = el;
        if (typeof ref === "function") ref(el);
        else if (ref) ref.current = el;
      }}
      className={`scroll ${className}`}
    >
      {children}
    </div>
  );
}
