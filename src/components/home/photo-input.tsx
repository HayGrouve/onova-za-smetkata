import type { RefObject } from 'react'

/**
 * The file input behind a photo button. Browsers open the camera or the
 * gallery only from the tap itself, so the button clicks this one directly.
 * The same photo picked twice in a row still counts.
 */
export function PhotoInput({
  ref,
  camera,
  onPhotos,
}: {
  ref: RefObject<HTMLInputElement | null>
  /** False picks any number of photos from the gallery. */
  camera: boolean
  onPhotos: (files: File[]) => void
}) {
  return (
    <input
      ref={ref}
      type="file"
      accept="image/*,.heic,.heif"
      capture={camera ? 'environment' : undefined}
      multiple={!camera}
      className="hidden"
      tabIndex={-1}
      aria-hidden
      data-testid={camera ? 'photo-camera' : 'photo-gallery'}
      onChange={(event) => {
        const files = Array.from(event.target.files ?? [])
        event.target.value = ''
        if (files.length > 0) onPhotos(files)
      }}
    />
  )
}
