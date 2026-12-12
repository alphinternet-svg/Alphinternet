import { createFileRoute } from "@tanstack/react-router";
import { Outlet } from "@tanstack/react-router";

export const Route = createFileRoute("/solutions")({
  head: () => ({
    meta: [
      { title: "Solutions — ALPHINTERNET" },
      { name: "description", content: "Home, SME and Corporate Internet solutions." },
      { property: "og:title", content: "Solutions — ALPHINTERNET" },
      { property: "og:description", content: "Home, SME and Corporate Internet solutions." },
    ],
  }),
  component: Outlet,
});
