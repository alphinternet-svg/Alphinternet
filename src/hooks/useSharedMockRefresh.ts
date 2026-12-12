import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { activateSharedMockState } from "@/services/api";

const sharedQueryKeys = [
  ["packages"],
  ["campaigns"],
  ["coverage"],
  ["statistics"],
  ["testimonials"],
  ["faqs"],
  ["banners"],
  ["portal"],
];

export function useSharedMockRefresh() {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (import.meta.env.PROD) return;
    activateSharedMockState();
    for (const queryKey of sharedQueryKeys) {
      void queryClient.invalidateQueries({ queryKey });
    }
  }, [queryClient]);
}
