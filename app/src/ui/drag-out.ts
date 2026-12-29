import type { DragEvent } from 'react';
import { api, getActiveRemote } from './api';
import { isMac } from './platform';
import type { Attachment } from '../shared/types';

/*
 * Dragging a picture or a file out of a chat, as the file itself: onto the Finder, into a mail, into another app. A page
 * can only hand over a link, so the drag is macOS's own: the server finds the file and the app's window carries it
 * (src-tauri/src/drag_out.rs). In a browser, and for files that are on another computer, there is nothing to drag.
 */
const inApp = () => isMac && '__TAURI_INTERNALS__' in window;

export function dragsOut(projectId: string, a: Attachment | undefined): { draggable?: true; onDragStart?: (e: DragEvent) => void } {
  if (!a || !inApp() || getActiveRemote()) return {};
  return {
    draggable: true,
    onDragStart: (e) => {
      e.preventDefault();
      e.stopPropagation();
      // Gone meanwhile, or let go already: nothing to carry.
      void api('POST', `/api/projects/${projectId}/files/${a.id}/drag`, { name: a.name }).catch(() => undefined);
    },
  };
}
