import { Check, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { useAiEditStore } from '../../stores/ai-edit-store';
import { usePlaybackStore } from '../../stores/playback-store';
import { useUiStore } from '../../stores/ui-store';
import './ai-edit.css';

/**
 * Shown while an AI edit is being previewed on the timeline: keep it, put the timeline back as it
 * was, or go back to the options. Nothing is final until Keep.
 */
export function AiEditPreviewBar() {
    const preview = useAiEditStore((s) => s.preview);
    const keep = useAiEditStore((s) => s.keepPreview);
    const discard = useAiEditStore((s) => s.discardPreview);
    const playing = usePlaybackStore((s) => s.isPlaying);
    const notify = useUiStore((s) => s.notify);
    if (!preview) return null;

    const togglePlay = () => {
        const playback = usePlaybackStore.getState();
        if (playing) playback.pause();
        else playback.play();
    };

    return (
        <div className="aie-preview-bar" role="region" aria-label="AI edit preview">
            <div className="aie-preview-bar__text">
                <strong>Previewing the AI edit</strong>
                <span>Play it through, then keep it or put your timeline back.</span>
            </div>
            <button className="ke-btn ke-btn--sm" onClick={togglePlay}>
                {playing ? 'Pause' : 'Play'}
            </button>
            <button className="ke-btn ke-btn--sm" onClick={() => discard(true)} title="Undo the edit and change the options">
                <SlidersHorizontal size={13} /> Change options
            </button>
            <button
                className="ke-btn ke-btn--sm"
                onClick={() => {
                    discard(false);
                    notify('AI edit discarded. Your timeline is back as it was.', 'info');
                }}
            >
                <RotateCcw size={13} /> Discard
            </button>
            <button
                className="ke-btn ke-btn--sm ke-btn--primary"
                onClick={() => {
                    keep();
                    notify('AI edit kept. Everything is on the timeline to fine-tune (undo with Ctrl+Z).', 'success');
                }}
            >
                <Check size={13} /> Keep edit
            </button>
        </div>
    );
}
