/**
 * KenganSocial video editor. Layout and editing model follow OpenCut
 * (https://github.com/OpenCut-app/OpenCut, MIT); rendering and AI run on Kengan's backend.
 */
import { useEffect } from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import { Loader2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useEditorStore as useHandoffStore } from '../stores/editorStore';
import { EditorHeader } from './components/EditorHeader';
import { AiEditStudio } from './components/ai-edit/AiEditStudio';
import { AiEditPreviewBar } from './components/ai-edit/AiEditPreviewBar';
import { ExportDialog } from './components/ExportDialog';
import { MediaPanel } from './components/media-panel/MediaPanel';
import { PreviewPanel } from './components/preview/PreviewPanel';
import { PropertiesPanel } from './components/properties/PropertiesPanel';
import { Timeline } from './components/timeline/Timeline';
import { PhoneLayout, RotatePrompt } from './components/phone/PhoneLayout';
import { Toast } from './components/Toast';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useEditorShortcuts } from './hooks/use-editor-shortcuts';
import { getElementEnd } from './lib/time';
import { useAiStore } from './stores/ai-store';
import { useAiEditStore } from './stores/ai-edit-store';
import { useMediaStore } from './stores/media-store';
import { usePlaybackStore } from './stores/playback-store';
import { getCanvasSize, startAutosave, useProjectStore } from './stores/project-store';
import { useTimelineStore } from './stores/timeline-store';
import { useUiStore } from './stores/ui-store';
import './editor.css';
import { perfEnabled } from './lib/perf';

/** Applies anything other pages queued for the editor (Content Studio upload, Trending template). */
async function consumeHandoff(projectKey: string) {
    const { file, words, viralClips, segments, aiEditStyle } = useHandoffStore.getState().consume();
    if (file) {
        const [item] = await useMediaStore.getState().addFiles([file], projectKey);
        if (item && segments?.length) {
            // Already cut (an edit plan from Clips): the kept cuts go straight onto the main track.
            useTimelineStore.getState().replaceMainTrackSegments(item.id, segments, item.duration);
            useAiStore.getState().setSource(item.id);
        } else if (item) {
            const timeline = useTimelineStore.getState();
            const main = timeline.tracks.find((t) => t.isMain);
            const start = main?.elements.reduce((end, el) => Math.max(end, getElementEnd(el)), 0) ?? 0;
            timeline.addMediaAtTime(item, start, main?.id);
            useAiStore.getState().setSource(item.id);
        }
    }
    if (words?.length) {
        useTimelineStore.getState().addCaptions(
            words.map((w) => ({ text: w.text, start: w.start / 1000, end: w.end / 1000 })),
            useAiStore.getState().captionStyle,
            getCanvasSize(useProjectStore.getState().ratio).height
        );
    }
    if (viralClips?.length) {
        useAiStore.getState().setViralClips(viralClips);
        useUiStore.getState().setActiveTab('ai');
    }
    // Podcasts page: open AI Edit on the new video with the chosen template selected.
    if (aiEditStyle) {
        const video = useMediaStore.getState().items.filter((i) => i.type === 'video').at(-1);
        useAiEditStore.setState({ selectedId: aiEditStyle, footageId: video?.id || null, extraFootageIds: [] });
        useAiEditStore.getState().openStudio();
    }
}

function ResizeHandle({ direction }: { direction: 'horizontal' | 'vertical' }) {
    return <PanelResizeHandle className={`ke-resize is-${direction}`} />;
}

// Benchmark hook (scripts/bench-editor.mjs): only with editor diagnostics on (?perf=1).
if (perfEnabled && typeof window !== 'undefined') {
    (window as unknown as { __keBench: unknown }).__keBench = { media: useMediaStore, timeline: useTimelineStore, playback: usePlaybackStore, project: useProjectStore };
}

// Touch screens up to phone size get the phone editor (landscape), or a rotate prompt in portrait.
// Tablets and narrow desktop windows keep the desktop layout.
const PHONE_EDITOR = '(pointer: coarse) and (max-width: 1000px) and (max-height: 1000px)';
const PORTRAIT = '(orientation: portrait)';

export default function Editor() {
    const { user } = useAuth();
    const status = useProjectStore((s) => s.status);
    const exportOpen = useUiStore((s) => s.exportOpen);
    const phone = useMediaQuery(PHONE_EDITOR);
    const portrait = useMediaQuery(PORTRAIT);

    useEditorShortcuts();

    useEffect(() => {
        if (!user?.uid) return undefined;
        let cancelled = false;
        let stopAutosave: (() => void) | null = null;
        const projectKey = `kengan-editor:${user.uid}`;
        (async () => {
            await useProjectStore.getState().load(projectKey);
            if (cancelled) return;
            await consumeHandoff(projectKey);
            stopAutosave = startAutosave();
        })();
        return () => {
            cancelled = true;
            stopAutosave?.();
            usePlaybackStore.getState().pause();
        };
    }, [user?.uid]);

    // Warn before leaving mid-export.
    useEffect(() => {
        const onBeforeUnload = (e: BeforeUnloadEvent) => {
            if (useUiStore.getState().exportOpen) e.preventDefault();
        };
        window.addEventListener('beforeunload', onBeforeUnload);
        return () => window.removeEventListener('beforeunload', onBeforeUnload);
    }, [exportOpen]);

    if (status !== 'ready') {
        return (
            <div className="ke-root ke-loading">
                <Loader2 size={22} className="ke-spin" />
                <span>Loading your project…</span>
            </div>
        );
    }

    if (phone && portrait) return <RotatePrompt />;

    if (phone) {
        return (
            <div className="ke-root ke-root--phone">
                <EditorHeader compact />
                <PhoneLayout />
                <ExportDialog />
                <AiEditStudio />
                <AiEditPreviewBar />
                <Toast />
            </div>
        );
    }

    return (
        <div className="ke-root">
            <EditorHeader />
            <div className="ke-mobile-gate">
                <p>The editor needs a larger screen. Open KenganSocial on a laptop or desktop to edit video.</p>
            </div>
            <PanelGroup direction="vertical" autoSaveId="kengan-editor-rows" className="ke-layout">
                <Panel defaultSize={62} minSize={30} maxSize={85}>
                    <PanelGroup direction="horizontal" autoSaveId="kengan-editor-cols">
                        <Panel defaultSize={24} minSize={15} maxSize={40}>
                            <MediaPanel />
                        </Panel>
                        <ResizeHandle direction="horizontal" />
                        <Panel defaultSize={52} minSize={30}>
                            <PreviewPanel />
                        </Panel>
                        <ResizeHandle direction="horizontal" />
                        <Panel defaultSize={24} minSize={15} maxSize={40}>
                            <PropertiesPanel />
                        </Panel>
                    </PanelGroup>
                </Panel>
                <ResizeHandle direction="vertical" />
                <Panel defaultSize={38} minSize={15} maxSize={70}>
                    <Timeline />
                </Panel>
            </PanelGroup>
            <ExportDialog />
            <AiEditStudio />
            <AiEditPreviewBar />
            <Toast />
        </div>
    );
}
