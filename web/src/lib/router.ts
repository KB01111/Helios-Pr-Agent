import { useEffect, useState } from "react";

export function navigate(to: string) {
  if (to === location.pathname + location.search) return;
  history.pushState(null, "", to);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function useLocation() {
  const [loc, setLoc] = useState(() => ({ path: location.pathname, search: location.search }));
  useEffect(() => {
    const on = () => setLoc({ path: location.pathname, search: location.search });
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  return loc;
}

export function useSearchParam(name: string): [string, (v: string) => void] {
  const { search } = useLocation();
  const value = new URLSearchParams(search).get(name) ?? "";
  const set = (v: string) => {
    const p = new URLSearchParams(location.search);
    if (v) p.set(name, v);
    else p.delete(name);
    const qs = p.toString();
    history.replaceState(null, "", `${location.pathname}${qs ? `?${qs}` : ""}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
  };
  return [value, set];
}
