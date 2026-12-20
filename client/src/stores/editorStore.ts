import { create } from 'zustand';

/**
 * Hand-off from other pages (Content Studio, Trending) into the editor.
 * The editor consumes and clears this on mount; the editor's own state lives in src/editor/stores.
 */
type Word = { text: string; start: number; end: number };
/** Cuts to lay on the main track, in source seconds (e.g. an edit plan from Clips). */
type Segment = { start: number; end: number; label?: string };
type ViralClip = { startSec: number; endSec: number; score: number; reason: string; thumbnailUrl: string | null };

interface EditorHandoffState {
    pendingFile: File | null;
    /** Words in milliseconds, matching the transcription service. */
    pendingWords: Word[] | null;
    pendingViralClips: ViralClip[] | null;
    pendingSegments: Segment[] | null;
    /** Open AI Edit on the handed-off video with this style or preset selected (Podcasts page). */
    pendingAiEditStyle: string | null;
    setVideo: (file: File | null, url?: string) => void;
    setTranscription: (t: { words: Word[] }) => void;
    setViralClips: (clips: ViralClip[]) => void;
    setSegments: (segments: Segment[]) => void;
    setAiEditStyle: (styleId: string | null) => void;
    consume: () => { file: File | null; words: Word[] | null; viralClips: ViralClip[] | null; segments: Segment[] | null; aiEditStyle: string | null };
}

export const useEditorStore = create<EditorHandoffState>((set, get) => ({
    pendingFile: null,
    pendingWords: null,
    pendingViralClips: null,
    pendingSegments: null,
    pendingAiEditStyle: null,
    setVideo: (file) => set({ pendingFile: file }),
    setTranscription: (t) => set({ pendingWords: t.words }),
    setViralClips: (clips) => set({ pendingViralClips: clips }),
    setSegments: (segments) => set({ pendingSegments: segments }),
    setAiEditStyle: (styleId) => set({ pendingAiEditStyle: styleId }),
    consume: () => {
        const { pendingFile, pendingWords, pendingViralClips, pendingSegments, pendingAiEditStyle } = get();
        set({ pendingFile: null, pendingWords: null, pendingViralClips: null, pendingSegments: null, pendingAiEditStyle: null });
        return { file: pendingFile, words: pendingWords, viralClips: pendingViralClips, segments: pendingSegments, aiEditStyle: pendingAiEditStyle };
    },
}));
