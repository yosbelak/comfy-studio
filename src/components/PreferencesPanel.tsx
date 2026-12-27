import { RotateCcw } from 'lucide-react';
import { EXIF_DEFAULTS, useExif, validShutter } from '@/services/exif';
import { useRuntime } from '@/store/studio';
import { useCombo } from './hooks';
import { Button, FieldLabel, ModelPicker, NumberInput, Section, Toggle } from './ui/primitives';

// same look as NumberInput, for the shutter text field that sits beside the number fields
const num = 'h-7 w-full rounded-md border border-ink-700 bg-ink-900 px-2 font-mono text-[12px] text-ink-100 outline-none focus:border-ink-500 pointer-coarse:h-9';
const text = 'block w-full rounded-lg border border-ink-700 bg-ink-950 px-3 py-1.5 text-[13px] text-ink-100 outline-none placeholder:text-ink-500 focus:border-ink-500 pointer-coarse:py-2.5';

/** Studio-wide preferences. Today: the camera EXIF written into future renders (saved as JPG instead of PNG). */
export function PreferencesPanel() {
  const p = useExif();
  const set = useExif.setState;
  const cameras = useCombo('SaveImageDSLRExif', 'camera');
  const hasNode = useRuntime((s) => !!s.objectInfo?.SaveImageDSLRExif);
  const off = !p.enabled || !hasNode;
  const realCamera = p.camera !== 'ComfyUI';

  return (
    <Section title="Camera EXIF" className="border-b-0">
      <div className="space-y-3">
        <p className="text-[11.5px] leading-snug text-ink-500">
          When enabled, each render saves a single JPG carrying both these camera EXIF details and ComfyUI generation metadata (instead of PNG). Turn off to save plain PNGs.
        </p>
        {!hasNode && <p className="text-[11.5px] text-danger">This ComfyUI has no Save Image (DSLR EXIF) node, so renders save as PNG.</p>}
        <Toggle checked={p.enabled} onChange={(enabled) => set({ enabled })} disabled={!hasNode} label="Save as single JPG with camera EXIF" />

        <fieldset disabled={off} className="space-y-3 disabled:opacity-50">
          <div>
            <FieldLabel hint={realCamera ? 'make, model and lens' : 'no real camera'}>Camera</FieldLabel>
            <ModelPicker value={p.camera} options={cameras.length ? cameras : [p.camera]} onChange={(camera) => set({ camera })} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <FieldLabel>ISO</FieldLabel>
              <NumberInput value={p.iso} onChange={(iso) => set({ iso })} min={50} max={102400} step={100} aria-label="ISO" />
            </div>
            <div>
              <FieldLabel hint={validShutter(p.shutter) ? 'seconds' : <span className="text-danger">e.g. 1/250</span>}>Shutter</FieldLabel>
              <input value={p.shutter} onChange={(e) => set({ shutter: e.target.value })} placeholder="1/250" aria-label="Shutter speed" spellCheck={false} className={num} />
            </div>
            <div>
              <FieldLabel>Aperture f/</FieldLabel>
              <NumberInput value={p.aperture} onChange={(aperture) => set({ aperture })} min={0.95} max={32} step={0.1} aria-label="Aperture" />
            </div>
            <div>
              <FieldLabel>Focal length mm</FieldLabel>
              <NumberInput value={p.focalLength} onChange={(focalLength) => set({ focalLength })} min={8} max={800} step={1} aria-label="Focal length" />
            </div>
          </div>
          <div>
            <FieldLabel hint="optional">Artist</FieldLabel>
            <input value={p.artist} onChange={(e) => set({ artist: e.target.value })} placeholder="Your name" aria-label="Artist" className={text} />
          </div>
          <div>
            <FieldLabel hint="50–100">JPG quality</FieldLabel>
            <NumberInput value={p.quality} onChange={(quality) => set({ quality })} min={50} max={100} step={1} aria-label="JPG quality" />
          </div>
          <p className="text-[11px] text-ink-500">Date taken is the moment each image is saved.</p>
        </fieldset>

        <Button size="sm" variant="ghost" onClick={() => set(EXIF_DEFAULTS)}>
          <RotateCcw className="size-3.5" /> Reset to defaults
        </Button>
      </div>
    </Section>
  );
}
