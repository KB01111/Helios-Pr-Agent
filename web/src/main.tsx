import { ClerkProvider } from "@clerk/react";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { ErrorBox, Spinner, ToastProvider } from "./components/ui";
import "./index.css";

// Follow the OS theme.
const media = window.matchMedia("(prefers-color-scheme: dark)");
const applyTheme = () => document.documentElement.classList.toggle("dark", media.matches);
applyTheme();
media.addEventListener("change", applyTheme);

/** The publishable key comes from the Worker at runtime, so one build works for any Clerk instance. */
function Root() {
  const [key, setKey] = useState<string | null>(import.meta.env.VITE_CLERK_PUBLISHABLE_KEY ?? null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (key) return;
    fetch("/api/public-config")
      .then((r) => r.json() as Promise<{ clerkPublishableKey?: string }>)
      .then((c) => (c.clerkPublishableKey ? setKey(c.clerkPublishableKey) : setError("CLERK_PUBLISHABLE_KEY is not set on the Worker")))
      .catch(() => setError("Could not load dashboard config"));
  }, [key]);
  if (error) return <ErrorBox error={error} />;
  if (!key) return <Spinner />;
  return (
    <ClerkProvider publishableKey={key} afterSignOutUrl="/">
      <ToastProvider>
        <App />
      </ToastProvider>
    </ClerkProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
