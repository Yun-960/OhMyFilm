import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { t } from "../src/renderer/i18n.js";
import { MessageQueue } from "../src/renderer/message-queue.js";

describe("MessageQueue", () => {
  it.each([
    { interruptOnSteer: false, label: "queue.steer", title: "queue.steerTitle" },
    { interruptOnSteer: true, label: "queue.interruptAndSteer", title: "queue.interruptAndSteerTitle" },
  ] as const)("offers $label alongside edit and remove actions for queued messages", ({ interruptOnSteer, label, title }) => {
    const html = renderToStaticMarkup(
      createElement(MessageQueue, {
        items: [{
          turnId: "turn-1",
          prompt: "Add a pause menu",
          mentions: [],
          references: [],
          images: [],
          attachments: [],
        }],
        disabled: false,
        interruptOnSteer,
        onEdit: () => undefined,
        onSteer: () => undefined,
        onRemove: () => undefined,
      }),
    );

    expect(html).toContain("Add a pause menu");
    expect(html).toContain(`aria-label="${t("queue.editTitle")}"`);
    expect(html).toContain(`title="${t(title)}"`);
    expect(html).toContain(`<span>${t(label)}</span>`);
    expect(html).toContain(`aria-label="${t("queue.remove")}"`);
  });
});
