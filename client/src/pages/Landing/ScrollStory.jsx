import { useEffect, useRef, useState } from 'react';
import LoopVideo from './LoopVideo';
import './ScrollStory.css';

/**
 * "How it works" as one continuous story: the footage stays pinned while the steps scroll past,
 * and it changes with them (recording → moments found and reframed → shorts on the calendar).
 * Uses the real renderer output in /landing; no animation library. The active step is the one
 * crossing the middle of the screen; `--p` (0..1) is the scroll progress through the section, for
 * the progress rail. With reduced motion the stage does not pin and changes without movement.
 */
const STEPS = [
    {
        title: 'Bring one long recording',
        text: 'A podcast, livestream or webinar, as it was recorded. Landscape is fine. Up to 2 GB.',
        caption: 'studio-wide.mp4 · 58:12',
    },
    {
        title: 'The best moments are found and reframed',
        text: 'Each moment is ranked by how likely it is to hold attention. The vertical crop follows whoever is talking, and two people each get half the screen.',
        caption: '3 moments found · faces tracked',
    },
    {
        title: 'A week of shorts, scheduled',
        text: 'Captions are burned in, then the shorts go on your calendar for TikTok, Reels and Shorts from one place.',
        caption: 'Tue 18:00 · Wed 12:30 · Fri 17:00',
    },
];

const MOMENTS = [
    { at: 18, score: 94, img: 'moment-1' },
    { at: 46, score: 88, img: 'moment-2' },
    { at: 71, score: 81, img: 'moment-3' },
];

const SHORTS = [
    { name: 'clip-split', when: 'Tue 18:00', where: 'TikTok' },
    { name: 'clip-track', when: 'Wed 12:30', where: 'Reels' },
    { name: 'clip-karaoke', when: 'Fri 17:00', where: 'Shorts' },
];

export default function ScrollStory() {
    const root = useRef(null);
    const stepRefs = useRef([]);
    const [step, setStep] = useState(0);

    // Active step: the one crossing the reading band. On small screens the pinned stage fills the
    // top half, so the band sits lower, under the stage.
    useEffect(() => {
        const narrow = window.matchMedia('(max-width: 900px)').matches;
        const io = new IntersectionObserver(
            (entries) => {
                for (const e of entries) if (e.isIntersecting) setStep(Number(e.target.dataset.step));
            },
            { rootMargin: narrow ? '-56% 0px -40% 0px' : '-45% 0px -45% 0px' }
        );
        stepRefs.current.forEach((el) => el && io.observe(el));
        return () => io.disconnect();
    }, []);

    // Scroll progress through the section, only while it is on screen.
    useEffect(() => {
        const el = root.current;
        if (!el) return undefined;
        let raf = 0;
        let visible = false;
        const update = () => {
            raf = 0;
            const r = el.getBoundingClientRect();
            const total = Math.max(1, r.height - window.innerHeight);
            el.style.setProperty('--p', String(Math.min(1, Math.max(0, -r.top / total))));
        };
        const onScroll = () => {
            if (visible && !raf) raf = requestAnimationFrame(update);
        };
        const io = new IntersectionObserver(([e]) => {
            visible = e.isIntersecting;
            if (visible) onScroll();
        });
        io.observe(el);
        window.addEventListener('scroll', onScroll, { passive: true });
        window.addEventListener('resize', onScroll);
        return () => {
            io.disconnect();
            window.removeEventListener('scroll', onScroll);
            window.removeEventListener('resize', onScroll);
            if (raf) cancelAnimationFrame(raf);
        };
    }, []);

    return (
        <section className="lp-story container" ref={root} aria-labelledby="story-title" data-step={step}>
            <div className="lp-story__text">
                <header className="lp-story__head">
                    <span className="lp-kicker">How it works</span>
                    <h2 id="story-title">
                        From one recording to a week of <em>content</em>
                    </h2>
                </header>
                <ol className="lp-story__steps">
                    {STEPS.map((s, i) => (
                        <li key={s.title} ref={(el) => (stepRefs.current[i] = el)} data-step={i} className={`lp-story__step ${i === step ? 'is-active' : ''}`} aria-current={i === step ? 'step' : undefined}>
                            <span className="lp-story__num">{String(i + 1).padStart(2, '0')}</span>
                            <h3>{s.title}</h3>
                            <p>{s.text}</p>
                        </li>
                    ))}
                </ol>
            </div>

            <div className="lp-story__stage-wrap">
                <div className="lp-story__stage" aria-hidden="true">
                    <div className="lp-story__rail">
                        <i />
                    </div>

                    {/* 1 + 2: the landscape recording; in step 2 a vertical crop tracks the speaker. */}
                    <div className="lp-story__wide">
                        <LoopVideo name="studio-wide" className="lp-story__media" />
                        <span className="lp-story__crop" />
                    </div>

                    {/* 2: moments found along the recording's timeline. */}
                    <div className="lp-story__timeline">
                        <i className="lp-story__track" />
                        {MOMENTS.map((m, i) => (
                            <span key={m.img} className="lp-story__moment" style={{ left: `${m.at}%`, '--i': i }}>
                                <img src={`/landing/${m.img}.jpg`} alt="" loading="lazy" />
                                <b>{m.score}</b>
                            </span>
                        ))}
                    </div>

                    {/* 3: finished shorts, each with its slot on the calendar. */}
                    <div className="lp-story__shorts">
                        {SHORTS.map((s, i) => (
                            <figure key={s.name} className="lp-story__short" style={{ '--i': i }}>
                                <div className="lp-story__phone">
                                    {step === 2 ? <LoopVideo name={s.name} className="lp-story__media" /> : <img src={`/landing/${s.name}.jpg`} alt="" className="lp-story__media" loading="lazy" />}
                                </div>
                                <figcaption>
                                    <strong>{s.when}</strong> {s.where}
                                </figcaption>
                            </figure>
                        ))}
                    </div>

                    <p className="lp-story__caption">{STEPS[step].caption}</p>
                </div>
            </div>
        </section>
    );
}
