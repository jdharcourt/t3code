import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { Button } from "./button";

it("keeps the Notra surface and accessible label through loading and progress", async () => {
  const action = vi.fn();
  const control = (loading = false, progress?: number) => (
    <Button
      variant="outline"
      aria-describedby="hint"
      loading={loading}
      {...(progress === undefined ? {} : { progress })}
      onClick={action}
    >
      Upload
    </Button>
  );
  await using view = await render(control());
  const button = view.getByRole("button", { name: "Upload" }).element() as HTMLButtonElement;
  expect(getComputedStyle(button).backgroundImage).toContain("linear-gradient");
  expect(getComputedStyle(button).boxShadow).toContain("inset");
  await view.rerender(control(true));
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.querySelector('[data-slot="button-loader"]')).not.toBeNull();
  await act(() => button.click());
  expect(action).not.toHaveBeenCalled();
  await view.rerender(control(false, 35));
  expect(button.getAttribute("aria-describedby")?.split(" ")).toHaveLength(2);
  expect(button.querySelector("[hidden]")?.textContent).toBe("35%");
  expect(button).toBeDisabled();
  await view.rerender(control());
  expect(button.getAttribute("aria-describedby")).toBe("hint");
  expect(button.hasAttribute("aria-busy")).toBe(false);
  await act(() => button.click());
  expect(action).toHaveBeenCalledOnce();
});

it("keeps custom links and ghost controls transparent", async () => {
  await using view = await render(
    <Button variant="ghost" render={<a href="#settings" />}>
      Settings
    </Button>,
  );
  const link = view.getByRole("link", { name: "Settings" }).element();
  expect(link.getAttribute("href")).toBe("#settings");
  expect(link.hasAttribute("type")).toBe(false);
  expect(getComputedStyle(link).backgroundImage).toBe("none");
});
