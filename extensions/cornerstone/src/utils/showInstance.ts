import { vec3 } from 'gl-matrix';

/**
 * Shows one DICOM instance (and frame) in the viewer: CreateReport asks for the slice of a key
 * image (CreateReport#458). In a viewport that already shows the series, otherwise in the active one.
 */
export interface InstanceReference {
  studyInstanceUid: string;
  seriesInstanceUid?: string;
  sopInstanceUid: string;
  frameNumber?: number;
}

export type ShowInstanceResult = 'shown' | 'other-study' | 'not-found';

const POLL_MS = 100;
/** How long the series may take to arrive, and then the viewport to load it. */
const WAIT_MS = 7000;
/** A viewport of a volume shows slices only along its own normal. */
const SAME_PLANE = 0.99;

const until = async <T>(look: () => T | undefined | null, waitMs: number): Promise<T | null> => {
  const end = Date.now() + waitMs;
  for (;;) {
    const found = look();
    if (found || Date.now() >= end) {
      return found || null;
    }
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
  }
};

/** The place of an instance's frame in a stack; -1 when the stack does not hold it. */
export const indexInStack = (
  imageIds: string[],
  instance: { imageId?: string },
  frameNumber = 1
): number => {
  if (!instance?.imageId) {
    return -1;
  }
  const withoutFrame = (id: string) =>
    id.replace(/\/frames\/\d+$/, '').replace(/([?&])frame=\d+/, '$1');
  const own = imageIds.flatMap((id, i) =>
    withoutFrame(id) === withoutFrame(instance.imageId) ? [i] : []
  );
  const exact = own.find(i => new RegExp(`(/frames/|[?&]frame=)${frameNumber}$`).test(imageIds[i]));
  // One image per instance: whatever its address says about frames, it is the one.
  return exact ?? (own.length === 1 ? own[0] : -1);
};

/** Moves a volume viewport along its normal onto the instance's plane; false when it shows another plane. */
export const moveToPlane = (viewport, instance): boolean => {
  const position = instance.ImagePositionPatient?.map(Number);
  const orientation = instance.ImageOrientationPatient?.map(Number);
  const { viewPlaneNormal, focalPoint, position: eye } = viewport.getCamera();
  if (position?.length !== 3 || orientation?.length !== 6 || !viewPlaneNormal) {
    return false;
  }
  const normal = vec3.cross(vec3.create(), orientation.slice(0, 3), orientation.slice(3));
  if (Math.abs(vec3.dot(normal, viewPlaneNormal)) < SAME_PLANE) {
    return false;
  }
  const distance = vec3.dot(vec3.sub(vec3.create(), position, focalPoint), viewPlaneNormal);
  const moved = (point: number[]) => point.map((value, i) => value + distance * viewPlaneNormal[i]);
  viewport.setCamera({ focalPoint: moved(focalPoint), position: moved(eye) });
  viewport.render();
  return true;
};

export async function showInstance(
  { servicesManager, commandsManager, jumpToSlice }: any,
  { studyInstanceUid, seriesInstanceUid, sopInstanceUid, frameNumber }: InstanceReference,
  waitMs = WAIT_MS
): Promise<ShowInstanceResult> {
  const {
    displaySetService,
    viewportGridService,
    hangingProtocolService,
    cornerstoneViewportService,
  } = servicesManager.services;

  const ofStudy = () =>
    displaySetService
      .getActiveDisplaySets()
      .filter(displaySet => displaySet.StudyInstanceUID === studyInstanceUid);
  if (ofStudy().length === 0) {
    return 'other-study';
  }
  const instanceOf = displaySet =>
    displaySet.instances?.find(instance => instance.SOPInstanceUID === sopInstanceUid);
  // The series of an open study arrive one after the other.
  const displaySet = await until(
    () =>
      ofStudy().find(
        one =>
          !one.unsupported &&
          (!seriesInstanceUid || one.SeriesInstanceUID === seriesInstanceUid) &&
          instanceOf(one)
      ),
    waitMs
  );
  if (!displaySet) {
    return 'not-found';
  }
  const instance = instanceOf(displaySet);

  const moveIn = (viewportId: string): boolean => {
    const viewport = cornerstoneViewportService.getCornerstoneViewport(viewportId);
    if (!viewport?.getImageIds) {
      return false;
    }
    // Only a stack has its images in the order it shows them.
    if (viewport.setImageIdIndex) {
      const imageIndex = indexInStack(viewport.getImageIds(), instance, frameNumber);
      if (imageIndex < 0) {
        return false;
      }
      jumpToSlice(viewport.element, { imageIndex });
      return true;
    }
    return viewport.getImageIds().length > 0 && moveToPlane(viewport, instance);
  };
  const shown = (viewportId: string): ShowInstanceResult => {
    viewportGridService.setActiveViewportId(viewportId);
    return 'shown';
  };

  const { viewports, activeViewportId, isHangingProtocolLayout } = viewportGridService.getState();
  const holding = [...viewports.entries()]
    .filter(([, { displaySetInstanceUIDs }]) =>
      displaySetInstanceUIDs?.includes(displaySet.displaySetInstanceUID)
    )
    .map(([id]) => id)
    // The active one first: the radiologist is looking at it.
    .sort((a, b) => Number(b === activeViewportId) - Number(a === activeViewportId));
  const there = holding.find(moveIn);
  if (there) {
    return shown(there);
  }

  let viewportsToUpdate;
  try {
    viewportsToUpdate = hangingProtocolService.getViewportsRequireUpdate(
      activeViewportId,
      displaySet.displaySetInstanceUID,
      isHangingProtocolLayout
    );
  } catch (error) {
    // A layout whose rules do not take this series in the active viewport.
    console.warn('CreateReport: the slice cannot be shown in this layout:', error);
    return 'not-found';
  }
  commandsManager.run('setDisplaySetsForViewports', { viewportsToUpdate });
  const viewportId = viewportsToUpdate[0]?.viewportId ?? activeViewportId;
  // The viewport still holds its last series until the new one is loaded, and `moveIn` finds nothing there.
  return (await until(() => moveIn(viewportId), waitMs)) ? shown(viewportId) : 'not-found';
}
