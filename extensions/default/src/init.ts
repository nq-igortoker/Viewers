import { DicomMetadataStore, classes } from '@ohif/core';
import { calculateSUVScalingFactors } from '@cornerstonejs/calculate-suv';
import { Icons } from '@ohif/ui-next';

import getPTImageIdInstanceMetadata from './getPTImageIdInstanceMetadata';
import { registerHangingProtocolAttributes } from './hangingprotocols';
import { HotkeysManager } from '@ohif/core';
import ReportIcon from './Components/ReportIcon';
import {
  initAppHandshake,
  hasAppConnection,
  hasNotesConnection,
  onNoteResult,
  onShowImage,
  reconnectToApp,
  sendNoteToApp,
} from './utils/createReportIncrementalHandoff';
import { useCreateReportDictationStore } from './stores/useCreateReportDictationStore';
import { dropHeldCapture, sendHeldCapture } from './utils/dictationCapture';
import { useCreateReportFindingsStore } from './stores/useCreateReportFindingsStore';

const metadataProvider = classes.MetadataProvider;

/**
 *
 * @param {Object} servicesManager
 * @param {Object} configuration
 */
export default function init({
  servicesManager,
  commandsManager,
  hotkeysManager,
}: withAppTypes): void {
  // Register custom "R" icon for Generate Report button
  Icons.addIcon('tool-generate-report', ReportIcon);

  // CreateReport#97: if this viewer was opened by the CreateReport main
  // window, establish the direct image channel (CR_VIEWER_READY → CR_HELLO)
  const createReportConfig = (window as any).config?.createReport;
  if (createReportConfig?.baseUrl) {
    try {
      const allowedAppOrigins: string[] = createReportConfig.allowedAppOrigins?.length
        ? createReportConfig.allowedAppOrigins
        : [new URL(createReportConfig.baseUrl).origin];
      initAppHandshake(allowedAppOrigins);
      // CreateReport#183: the mic next to the chip sends its recordings over
      // that channel, and hears back from it.
      const dictation = useCreateReportDictationStore.getState();
      dictation.configure({
        send: sendNoteToApp,
        isConnected: hasNotesConnection,
        isAppThere: hasAppConnection,
        reconnect: () => reconnectToApp(createReportConfig.baseUrl),
        onSaved: (studyInstanceUid, findingId) => {
          useCreateReportFindingsStore.getState().registerNote(studyInstanceUid, findingId);
          // The slice the note is about goes once the note is there (CreateReport#427).
          void sendHeldCapture();
        },
        onDropped: dropHeldCapture,
      });
      // The slice of a key image, from its card in the report (CreateReport#458).
      onShowImage(
        async ({ requestId: _requestId, ...reference }) =>
          ((await commandsManager.run('showInstance', reference)) as 'shown') ?? 'not-found'
      );
      onNoteResult(result => useCreateReportDictationStore.getState().receive(result));
    } catch (error) {
      console.warn('CreateReport handshake init failed:', error);
    }
  }

  const { toolbarService, cineService, viewportGridService } = servicesManager.services;

  toolbarService.registerEventForToolbarUpdate(cineService, [
    cineService.EVENTS.CINE_STATE_CHANGED,
  ]);

  toolbarService.registerEventForToolbarUpdate(hotkeysManager, [
    HotkeysManager.EVENTS.HOTKEY_PRESSED,
  ]);

  // Add
  DicomMetadataStore.subscribe(DicomMetadataStore.EVENTS.INSTANCES_ADDED, handleScalingModules);

  // If the metadata for PET has changed by the user (e.g. manually changing the PatientWeight)
  // we need to recalculate the SUV Scaling Factors
  DicomMetadataStore.subscribe(DicomMetadataStore.EVENTS.SERIES_UPDATED, handleScalingModules);

  // Adds extra custom attributes for use by hanging protocols
  registerHangingProtocolAttributes({ servicesManager });

  // Function to process and subscribe to events for a given set of commands and listeners
  const eventSubscriptions = [];
  const subscribeToEvents = listeners => {
    Object.entries(listeners).forEach(([event, commands]) => {
      const supportedEvents = [
        viewportGridService.EVENTS.ACTIVE_VIEWPORT_ID_CHANGED,
        viewportGridService.EVENTS.VIEWPORTS_READY,
      ];

      if (supportedEvents.includes(event)) {
        const subscriptionKey = `${event}_${JSON.stringify(commands)}`;

        if (eventSubscriptions.includes(subscriptionKey)) {
          return;
        }

        viewportGridService.subscribe(event, eventData => {
          const viewportId = eventData?.viewportId ?? viewportGridService.getActiveViewportId();

          commandsManager.run(commands, { viewportId });
        });

        eventSubscriptions.push(subscriptionKey);
      }
    });
  };

  toolbarService.subscribe(toolbarService.EVENTS.TOOL_BAR_MODIFIED, state => {
    const { buttons } = state;
    for (const [id, button] of Object.entries(buttons)) {
      const { buttonSection, items, listeners } = button.props || {};

      // Handle group items' listeners
      if (buttonSection && items) {
        items.forEach(item => {
          if (item.listeners) {
            subscribeToEvents(item.listeners);
          }
        });
      }

      // Handle button listeners
      if (listeners) {
        subscribeToEvents(listeners);
      }
    }
  });
}

const handleScalingModules = ({ SeriesInstanceUID, StudyInstanceUID }) => {
  const { instances } = DicomMetadataStore.getSeries(StudyInstanceUID, SeriesInstanceUID);

  if (!instances?.length) {
    return;
  }

  const modality = instances[0].Modality;

  const allowedModality = ['PT', 'RTDOSE'];

  if (!allowedModality.includes(modality)) {
    return;
  }

  const imageIds = instances.map(instance => instance.imageId);
  const instanceMetadataArray = [];

  if (modality === 'RTDOSE') {
    const DoseGridScaling = instances[0].DoseGridScaling;
    const DoseSummation = instances[0].DoseSummation;
    const DoseType = instances[0].DoseType;
    const DoseUnit = instances[0].DoseUnit;
    const NumberOfFrames = instances[0].NumberOfFrames;
    const imageId = imageIds[0];

    // add scaling module to the metadata
    // since RTDOSE is always a multiframe we should add the scaling module to each frame
    for (let i = 0; i < NumberOfFrames; i++) {
      const frameIndex = i + 1;

      // Todo: we should support other things like wadouri, local etc
      const newImageId = `${imageId.replace(/\/frames\/\d+$/, '')}/frames/${frameIndex}`;
      metadataProvider.addCustomMetadata(newImageId, 'scalingModule', {
        DoseGridScaling,
        DoseSummation,
        DoseType,
        DoseUnit,
      });
    }

    return;
  }

  // try except block to prevent errors when the metadata is not correct
  try {
    imageIds.forEach(imageId => {
      const instanceMetadata = getPTImageIdInstanceMetadata(imageId);
      if (instanceMetadata) {
        instanceMetadataArray.push(instanceMetadata);
      }
    });

    if (!instanceMetadataArray.length) {
      return;
    }

    const suvScalingFactors = calculateSUVScalingFactors(instanceMetadataArray);
    instanceMetadataArray.forEach((instanceMetadata, index) => {
      metadataProvider.addCustomMetadata(
        imageIds[index],
        'scalingModule',
        suvScalingFactors[index]
      );
    });
  } catch (error) {
    console.log(error);
  }
};
