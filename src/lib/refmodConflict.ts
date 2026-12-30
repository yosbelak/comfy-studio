/**
 * Pure conflict detection between MiniMax H3 RefMods and Krea 2 refine / Denoise.
 * Krea 2 does not read H3 RefMod conditioning, so running Krea 2 refine or Krea 2 Denoise
 * on top of H3 RefMods can wash out or overwrite the RefMod character's facial identity.
 */
import type { DenoisePicture, GenerationResult, H3RefModSlot, H3Settings, ImageRef, ProfileId } from '@/types/comfy';
import { activeH3RefMods } from './pipelines';

const imageKey = (img: ImageRef) => `${img.type}/${img.subfolder}/${img.filename}`;

export interface H3RefineConflict {
  hasConflict: boolean;
  modNames: string[];
  refineDenoise: number;
}

export interface DenoiseRefModConflict {
  hasConflict: boolean;
  fromTargetImages: boolean;
  fromActiveStack: boolean;
  /** Distinct human-readable RefMod names found on target image(s) and/or the active H3 stack. */
  modNames: string[];
  targetModCount: number;
}

const displayName = (m: Pick<H3RefModSlot, 'name' | 'label'>) =>
  m.label?.trim() || m.name.split('/').pop() || m.name;

/** True when H3 Image is selected and BOTH active H3 RefMods AND Krea 2 skin/detail refine are enabled. */
export function detectH3RefModRefineConflict(state: {
  profile: ProfileId;
  h3: Pick<H3Settings, 'refine' | 'refineDenoise' | 'refMods'>;
}): H3RefineConflict {
  if (state.profile !== 'h3' || !state.h3.refine) {
    return { hasConflict: false, modNames: [], refineDenoise: state.h3.refineDenoise };
  }
  const active = activeH3RefMods(state.h3.refMods);
  return {
    hasConflict: active.length > 0,
    modNames: active.map(displayName),
    refineDenoise: state.h3.refineDenoise,
  };
}

/**
 * True when opening or running the standalone Krea 2 Denoise tab while:
 * - at least one target picture was generated using H3 RefMods, OR
 * - H3 currently has active RefMods loaded in the studio.
 */
export function detectDenoiseRefModConflict(
  list: DenoisePicture[],
  history: GenerationResult[],
  activeRefMods?: H3RefModSlot[],
): DenoiseRefModConflict {
  const activeMods = activeH3RefMods(activeRefMods);
  const byImg = new Map<string, GenerationResult>();
  for (const h of history) {
    for (const img of h.images) {
      const k = imageKey(img);
      if (!byImg.has(k)) byImg.set(k, h);
    }
  }

  const targetNames: string[] = [];
  let targetModCount = 0;

  for (const pic of list) {
    const match = byImg.get(imageKey(pic.image));
    if (!match) continue;
    const reqMods = match.request.profile === 'h3' ? activeH3RefMods(match.request.h3?.refMods) : [];
    const badgeHasMod = /^H3-(?:REF-)?MOD(?:-|$)/.test(match.badge);
    if (reqMods.length > 0 || badgeHasMod) {
      targetModCount += 1;
      for (const m of reqMods) targetNames.push(displayName(m));
    }
  }

  const fromTargetImages = targetModCount > 0;
  const fromActiveStack = activeMods.length > 0;
  const modNames = [...new Set([...targetNames, ...activeMods.map(displayName)])];

  return {
    hasConflict: fromTargetImages || fromActiveStack,
    fromTargetImages,
    fromActiveStack,
    modNames,
    targetModCount,
  };
}
