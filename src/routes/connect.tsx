import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/connect")({
  beforeLoad: ({ location }) => {
    throw redirect({ href: location.href.replace(/^\/connect(?=[/?#]|$)/, "/new-connection") });
  },
});
