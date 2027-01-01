import { CameraIcon, Loader2Icon } from 'lucide-react'
import { useRef } from 'react'
import { PhotoInput } from '#/components/home/photo-input.tsx'
import { SlowStart } from '#/components/home/slow-start.tsx'
import { Button } from '#/components/ui/button.tsx'
import { useStartBill } from '#/hooks/use-start-bill.ts'

/** Home's one way in: the receipt's photo, or the two quiet ways without it. */
export function StartBill() {
  const { mayStart, start, starting, slowStart, giveUp } = useStartBill()
  const cameraRef = useRef<HTMLInputElement>(null)
  const galleryRef = useRef<HTMLInputElement>(null)
  const startWithPhotos = (files: File[]) =>
    void start({ kind: 'photos', files })

  return (
    <section aria-label="Започни сметка" className="flex flex-col gap-1">
      <PhotoInput ref={cameraRef} camera onPhotos={startWithPhotos} />
      <PhotoInput ref={galleryRef} camera={false} onPhotos={startWithPhotos} />
      <Button
        size="lg"
        disabled={starting}
        onClick={() => {
          if (mayStart('photos')) cameraRef.current?.click()
        }}
      >
        {starting ? (
          <Loader2Icon
            className="animate-spin motion-reduce:animate-none"
            aria-hidden
          />
        ) : (
          <CameraIcon strokeWidth={2} aria-hidden />
        )}
        Снимай бележката
      </Button>
      <div className="flex flex-wrap justify-center gap-x-6">
        <Button
          variant="link"
          className="px-2"
          disabled={starting}
          onClick={() => {
            if (mayStart('photos')) galleryRef.current?.click()
          }}
        >
          От галерията
        </Button>
        <Button
          variant="link"
          className="px-2"
          disabled={starting}
          onClick={() => {
            if (mayStart('manual')) void start({ kind: 'manual' })
          }}
        >
          Въведи на ръка
        </Button>
      </div>
      <SlowStart slowStart={slowStart} giveUp={giveUp} />
    </section>
  )
}
