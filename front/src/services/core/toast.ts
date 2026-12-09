import ToastEventBus from "primevue/toasteventbus";

interface ToastMessage {
  severity?: "success" | "info" | "warn" | "error";
  summary: string;
  detail?: string;
  life?: number;
}

function showToast(message: ToastMessage): void {
  ToastEventBus.emit("add", message);
}

export function toastError(summary: string, detail?: string): void {
  showToast({ severity: "error", summary, detail, life: 5000 });
}

export function toastSuccess(summary: string, detail?: string): void {
  showToast({ severity: "success", summary, detail, life: 3000 });
}

export function toastInfo(summary: string, detail?: string): void {
  showToast({ severity: "info", summary, detail, life: 3000 });
}

export function toastWarn(summary: string, detail?: string): void {
  showToast({ severity: "warn", summary, detail, life: 5000 });
}
