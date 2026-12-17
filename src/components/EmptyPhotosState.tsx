import { ImageOff } from "lucide-react";

interface EmptyPhotosStateProps {
  title?: string;
  description?: string;
}

const EmptyPhotosState = ({
  title = "No photos yet",
  description = "Upload photos to get started.",
}: EmptyPhotosStateProps) => (
  <div className="mx-auto my-10 flex max-w-md flex-col items-center justify-center rounded-lg border border-dashed border-gallery-line bg-gallery-surface/60 px-6 py-14 text-center">
    <div className="mb-3.5 grid size-12 place-items-center rounded-md bg-tech-blue-soft text-tech-blue">
      <ImageOff className="h-5 w-5" strokeWidth={1.6} aria-hidden="true" />
    </div>
    <h3 className="text-base font-semibold tracking-[-0.015em] text-gallery-ink">{title}</h3>
    <p className="mt-1.5 text-sm text-gallery-stone text-pretty">{description}</p>
  </div>
);

export default EmptyPhotosState;
