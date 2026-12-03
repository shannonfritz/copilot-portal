import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

interface View { s: number; x: number; y: number }

const MAX_SCALE = 10;
const BAR_SPACE = 64; // room kept free below the stage for the toolbar

/**
 * Full-screen image viewer with zoom and pan. Opens fitted to the window;
 * wheel/pinch zooms toward the pointer, drag pans, double-click/double-tap
 * toggles fit and actual size, and +/-/0/1/Esc work from the keyboard.
 * Clicking the backdrop (not after a drag) closes it.
 */
export function ImageLightbox({ src, info, onClose }: { src: string; info?: (dims: { w: number; h: number } | null) => string | null; onClose: () => void }) {
	const stageRef = useRef<HTMLDivElement>(null);
	const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
	const [view, setView] = useState<View>({ s: 1, x: 0, y: 0 });
	const [fitted, setFitted] = useState(true);
	const [dragging, setDragging] = useState(false);
	const viewRef = useRef(view);
	viewRef.current = view;
	const pointers = useRef(new Map<number, { x: number; y: number }>());
	const gesture = useRef<{ moved: boolean; startX: number; startY: number; pinchDist?: number; pinchScale?: number }>({ moved: false, startX: 0, startY: 0 });
	const lastTap = useRef<{ t: number; x: number; y: number } | null>(null);

	const stageSize = () => {
		const r = stageRef.current?.getBoundingClientRect();
		return { w: r?.width ?? window.innerWidth, h: r?.height ?? window.innerHeight - BAR_SPACE };
	};

	const fitScale = useCallback(() => {
		if (!dims) return 1;
		const { w, h } = stageSize();
		return Math.min(1, (w * 0.95) / dims.w, (h * 0.95) / dims.h);
	}, [dims]);

	const fit = useCallback(() => {
		if (!dims) return;
		const s = fitScale();
		const { w, h } = stageSize();
		setView({ s, x: (w - dims.w * s) / 2, y: (h - dims.h * s) / 2 });
		setFitted(true);
	}, [dims, fitScale]);

	/** Zoom to scale `ns`, keeping the stage point (px, py) fixed under the pointer. */
	const zoomAt = useCallback((px: number, py: number, ns: number) => {
		const min = Math.min(fitScale(), 1) / 2;
		const v = viewRef.current;
		const s = Math.min(MAX_SCALE, Math.max(min, ns));
		setView({ s, x: px - (px - v.x) * (s / v.s), y: py - (py - v.y) * (s / v.s) });
		setFitted(false);
	}, [fitScale]);

	const zoomCenter = useCallback((factor: number) => {
		const { w, h } = stageSize();
		zoomAt(w / 2, h / 2, viewRef.current.s * factor);
	}, [zoomAt]);

	const toggleActual = useCallback((px: number, py: number) => {
		if (Math.abs(viewRef.current.s - 1) < 0.001) fit();
		else zoomAt(px, py, 1);
	}, [fit, zoomAt]);

	useLayoutEffect(() => { if (dims) fit(); }, [dims]); // eslint-disable-line react-hooks/exhaustive-deps

	useEffect(() => {
		const onResize = () => { if (fitted) fit(); };
		window.addEventListener('resize', onResize);
		return () => window.removeEventListener('resize', onResize);
	}, [fitted, fit]);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key === 'Escape') { e.preventDefault(); onClose(); }
			else if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomCenter(1.25); }
			else if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomCenter(0.8); }
			else if (e.key === '0') { e.preventDefault(); fit(); }
			else if (e.key === '1') { e.preventDefault(); const { w, h } = stageSize(); zoomAt(w / 2, h / 2, 1); }
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, [onClose, zoomCenter, fit, zoomAt]);

	// Wheel needs a non-passive listener to stop the page from scrolling.
	useEffect(() => {
		const el = stageRef.current;
		if (!el) return;
		const onWheel = (e: WheelEvent) => {
			e.preventDefault();
			const r = el.getBoundingClientRect();
			// Trackpad pinch arrives as ctrl+wheel with small deltas.
			const k = e.ctrlKey ? 0.01 : 0.0015;
			zoomAt(e.clientX - r.left, e.clientY - r.top, viewRef.current.s * Math.exp(-e.deltaY * k));
		};
		el.addEventListener('wheel', onWheel, { passive: false });
		return () => el.removeEventListener('wheel', onWheel);
	}, [zoomAt]);

	const local = (e: { clientX: number; clientY: number }) => {
		const r = stageRef.current!.getBoundingClientRect();
		return { x: e.clientX - r.left, y: e.clientY - r.top };
	};

	const onPointerDown = (e: React.PointerEvent) => {
		stageRef.current?.setPointerCapture(e.pointerId);
		pointers.current.set(e.pointerId, local(e));
		if (pointers.current.size === 1) {
			gesture.current = { moved: false, startX: e.clientX, startY: e.clientY };
		} else if (pointers.current.size === 2) {
			const [a, b] = [...pointers.current.values()];
			gesture.current.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
			gesture.current.pinchScale = viewRef.current.s;
			gesture.current.moved = true;
		}
	};

	const onPointerMove = (e: React.PointerEvent) => {
		const prev = pointers.current.get(e.pointerId);
		if (!prev) return;
		const cur = local(e);
		pointers.current.set(e.pointerId, cur);
		if (pointers.current.size >= 2 && gesture.current.pinchDist) {
			const [a, b] = [...pointers.current.values()];
			const dist = Math.hypot(a.x - b.x, a.y - b.y);
			zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, gesture.current.pinchScale! * (dist / gesture.current.pinchDist));
			return;
		}
		if (!gesture.current.moved && Math.hypot(e.clientX - gesture.current.startX, e.clientY - gesture.current.startY) > 4) {
			gesture.current.moved = true;
			setDragging(true);
		}
		if (gesture.current.moved) {
			setView(v => ({ ...v, x: v.x + cur.x - prev.x, y: v.y + cur.y - prev.y }));
			setFitted(false);
		}
	};

	const onPointerUp = (e: React.PointerEvent) => {
		pointers.current.delete(e.pointerId);
		if (pointers.current.size > 0) return;
		setDragging(false);
		const onImage = (e.target as HTMLElement).tagName === 'IMG';
		if (gesture.current.moved) return;
		if (e.pointerType === 'touch') {
			const p = local(e);
			const last = lastTap.current;
			if (last && e.timeStamp - last.t < 300 && Math.hypot(p.x - last.x, p.y - last.y) < 30) {
				lastTap.current = null;
				toggleActual(p.x, p.y);
				return;
			}
			lastTap.current = { t: e.timeStamp, x: p.x, y: p.y };
			if (!onImage) setTimeout(() => { if (lastTap.current?.t === e.timeStamp) onClose(); }, 300);
			return;
		}
		if (!onImage && e.button === 0) onClose();
	};

	const pct = Math.round(view.s * 100);
	const btn = 'rounded px-2 py-1 text-xs font-medium hover:bg-white/15';
	const infoText = info?.(dims) ?? null;

	return (
		<div className="fixed inset-0 z-50 select-none" style={{ background: 'rgba(0,0,0,0.85)' }}>
			<div
				ref={stageRef}
				className="absolute inset-x-0 top-0 overflow-hidden"
				style={{ bottom: BAR_SPACE, touchAction: 'none', cursor: dragging ? 'grabbing' : fitted ? 'default' : 'grab' }}
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={onPointerUp}
				onPointerCancel={onPointerUp}
				onDoubleClick={(e) => { if ((e.target as HTMLElement).tagName === 'IMG') { const p = local(e); toggleActual(p.x, p.y); } }}
			>
				<img
					src={src}
					alt="Full size"
					draggable={false}
					className="absolute left-0 top-0 max-w-none"
					style={{
						transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})`,
						transformOrigin: '0 0',
						// Rounded only at or below fit; the radius is divided by the scale so it stays 8px on screen.
						borderRadius: view.s <= fitScale() + 0.001 ? 8 / view.s : 0,
						visibility: dims ? 'visible' : 'hidden',
						imageRendering: view.s > 2 ? 'pixelated' : 'auto',
					}}
					onLoad={(e) => setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
				/>
			</div>
			<div className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-3 px-3" style={{ height: BAR_SPACE }}>
				<div
					className="flex items-center gap-0.5 rounded-md px-1 py-0.5"
					style={{ background: 'rgba(0,0,0,0.6)', color: 'rgba(255,255,255,0.85)', border: '1px solid rgba(255,255,255,0.15)' }}
				>
					<button type="button" className={btn} onClick={() => zoomCenter(0.8)} title="Zoom out (-)">−</button>
					<span className="w-12 text-center font-mono text-xs">{pct}%</span>
					<button type="button" className={btn} onClick={() => zoomCenter(1.25)} title="Zoom in (+)">+</button>
					<button type="button" className={btn} onClick={fit} title="Fit to window (0)">Fit</button>
					<button type="button" className={btn} onClick={() => { const { w, h } = stageSize(); zoomAt(w / 2, h / 2, 1); }} title="Actual size (1)">1:1</button>
					<button type="button" className={btn} onClick={onClose} title="Close (Esc)">✕</button>
				</div>
				{infoText && (
					<div
						className="min-w-0 truncate rounded-md px-3 py-1.5 font-mono text-xs"
						style={{ background: 'rgba(0,0,0,0.6)', color: 'rgba(255,255,255,0.85)', border: '1px solid rgba(255,255,255,0.15)' }}
					>
						{infoText}
					</div>
				)}
			</div>
		</div>
	);
}
