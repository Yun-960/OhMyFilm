import type { ProjectState, PromptContext } from "../shared/contracts.js";
import { usesStandaloneCanvas } from "../shared/project-runtime.js";
import { CANVAS_INDEX_FILE, canvasDocumentPath, type CanvasDocumentDetail } from "../shared/canvas-document.js";
import { readCanvasDocuments, readCanvasIndex } from "./canvas-workspace.js";
import { canvasBoardPath } from "../shared/canvas-workspace.js";

export function designDocumentReference(detail: CanvasDocumentDetail): PromptContext {
  return {
    kind: "design-document",
    label: `${(detail.document.title || "Document").slice(0, 189)} (${detail.revision.slice(0, 8)})`,
    text: [
      "The user explicitly referenced this document snapshot for this message. It was captured from the saved Markdown source when the message was sent.",
      `Source: ${canvasDocumentPath(detail.document.id)}\nRevision: ${detail.revision}`,
      "Use this snapshot as context for the turn. The user's current request takes priority; mention relevant differences without changing the document unless asked. Before editing the document, reread the current Markdown source to preserve changes made since this snapshot.",
      "Image paths are relative to the Markdown file. Image links do not include image pixels. Read relevant images when evaluating visual direction.",
      `Document snapshot:\n${detail.document.markdown}`,
    ].join("\n\n"),
  };
}

export async function canvasDesignMetadata(project: ProjectState, hadDesign = false): Promise<string | undefined> {
  try {
    const index = await readCanvasIndex(project.workspacePath);
    const standalone = usesStandaloneCanvas(project.type);
    if (!index) return hadDesign && !standalone ? `This project currently has no saved main design in ${CANVAS_INDEX_FILE}. Do not rely on an earlier document snapshot as the current design.` : undefined;
    const documents = await readCanvasDocuments(project.workspacePath, index);
    const detail = standalone ? undefined : documents.find((document) => document.document.id === index.mainDocumentId);
    return [
      detail ? `Project design: ${JSON.stringify(detail.document.title)}. Source: ${canvasDocumentPath(detail.document.id)}. Revision: ${detail.revision}.` : standalone ? "Canvas documents are production references." : "No main design document is selected.",
      `Canvas workspace: canvas/AGENTS.md; index: ${CANVAS_INDEX_FILE}; assets: canvas/assets.json. Boards: ${JSON.stringify(index.boards.map((board) => ({ ...board, source: canvasBoardPath(board.id) })))}. Documents: ${JSON.stringify(documents.map((document) => ({ id: document.document.id, title: document.document.title, source: canvasDocumentPath(document.document.id), revision: document.revision })))}`,
      `Read relevant boards and Markdown documents for the requested work. ${standalone ? "" : "The main design document guides production. "}Names, descriptions and prompts identify assets; read their local files to inspect actual visuals. Reread current files before editing. Casual conversation needs no canvas reads. An explicit document snapshot in this message is the referenced version.`,
    ].join("\n");
  } catch (cause) {
    return `The current canvas workspace could not be read: ${cause instanceof Error ? cause.message : String(cause)}. Inspect ${CANVAS_INDEX_FILE} if it is relevant to the request; do not assume an earlier snapshot is current.`;
  }
}
