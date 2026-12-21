type AlbumFileDropHandlers = {
  canOpenUpload: () => boolean;
  onDragState: (dragging: boolean) => void;
  onFiles: (files: File[]) => void;
};

function isFileDrag(transfer: DataTransfer | null): transfer is DataTransfer {
  // FileList is protected before drop. Use the drag types/items for hover feedback.
  return Boolean(transfer && (transfer.types.includes("Files") ||
    Array.from(transfer.items).some((item) => item.kind === "file") ||
    transfer.files.length));
}

function targetsNativeFileInput(event: DragEvent) {
  return typeof HTMLInputElement !== "undefined" &&
    event.target instanceof HTMLInputElement && event.target.type === "file";
}

export function listenForAlbumFileDrops(window: Window, handlers: AlbumFileDropHandlers) {
  let dragging = false;
  let claimed = false;
  const setDragging = (next: boolean) => {
    if (dragging === next) return;
    dragging = next;
    handlers.onDragState(next);
  };
  const dragOver = (event: DragEvent) => {
    if (!isFileDrag(event.dataTransfer)) return;
    if (targetsNativeFileInput(event)) {
      setDragging(false);
      return;
    }
    event.preventDefault();
    const available = !claimed && handlers.canOpenUpload();
    // When a dialog already owns the drop, leave its dropEffect and handler alone.
    if (available) event.dataTransfer.dropEffect = "copy";
    setDragging(available);
  };
  const drop = (event: DragEvent) => {
    setDragging(false);
    if (!isFileDrag(event.dataTransfer) || targetsNativeFileInput(event)) return;
    // Never let an external file navigate away from this album. Do not stop
    // propagation: an open dialog may still handle its own files.
    event.preventDefault();
    if (claimed || !handlers.canOpenUpload()) return;
    const files = Array.from(event.dataTransfer.files);
    if (!files.length) return;
    claimed = true;
    handlers.onFiles(files);
  };
  const reset = () => setDragging(false);
  const dragLeave = (event: DragEvent) => {
    // Ignore transitions between descendants so the overlay doesn't flicker.
    if (event.relatedTarget === null && (
      event.clientX <= 0 || event.clientY <= 0 ||
      event.clientX >= window.innerWidth || event.clientY >= window.innerHeight
    )) reset();
  };

  const capture = { capture: true };
  window.addEventListener("dragover", dragOver, capture);
  window.addEventListener("dragleave", dragLeave, capture);
  window.addEventListener("drop", drop, capture);
  window.addEventListener("dragend", reset, capture);
  window.addEventListener("blur", reset);
  return () => {
    window.removeEventListener("dragover", dragOver, capture);
    window.removeEventListener("dragleave", dragLeave, capture);
    window.removeEventListener("drop", drop, capture);
    window.removeEventListener("dragend", reset, capture);
    window.removeEventListener("blur", reset);
    reset();
  };
}
