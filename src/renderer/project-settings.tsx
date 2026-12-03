import { useId } from "react";
import { createPortal } from "react-dom";
import type { ProjectState } from "../shared/contracts.js";
import { t } from "./i18n.js";
import { X } from "./icons.js";
import { ProjectGeneralSettings } from "./project-appearance-settings.js";
import { IconButton, useModal } from "./ui/index.js";

/** A project's name, appearance and file history. */
export function ProjectSettings({ project, onRename, onClose }: {
  project: ProjectState;
  onRename: (name: string) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const panel = useModal(true, onClose);
  return createPortal(
    <div className="ui-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={panel} className="ui-dialog ui-dialog-md project-settings" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <div className="ui-dialog-head">
          <h2 id={titleId} className="ui-dialog-title">{t("projectSettings.title")}</h2>
          <IconButton size="sm" label={t("common.close")} className="ui-dialog-close" onClick={onClose}><X size="md" /></IconButton>
        </div>
        <div className="project-settings-tab ui-dialog-body"><ProjectGeneralSettings project={project} onRename={onRename} /></div>
      </div>
    </div>,
    document.body,
  );
}
