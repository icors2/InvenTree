import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { Button, Group, Stack, Text } from '@mantine/core';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { PlacardBarcodeHit } from '../../hooks/UseQuickCountReadPlacard';
import { QuickCountPlacardChecklist } from './QuickCountPlacardChecklist';
import { displayRectToNormalized } from './quickCountPlacardImage';

type Props = Readonly<{
  imageUrl: string;
  imageWidth: number;
  imageHeight: number;
  barcodes: PlacardBarcodeHit[];
  hasPart: boolean;
  hasLocation: boolean;
  hasOrder: boolean;
  hasQty: boolean;
  busy: boolean;
  focusHint: 'part' | 'location' | 'order' | 'qty' | 'placard';
  onRetryCrop: (crop: {
    left: number;
    top: number;
    right: number;
    bottom: number;
  }) => void;
  onDismiss: () => void;
  onRetakePlacard?: () => void;
  onBarcodeTap: (hit: PlacardBarcodeHit) => void;
}>;

export function QuickCountPlacardSnapReview({
  imageUrl,
  imageWidth,
  imageHeight,
  barcodes,
  hasPart,
  hasLocation,
  hasOrder,
  hasQty,
  busy,
  focusHint,
  onRetryCrop,
  onDismiss,
  onRetakePlacard,
  onBarcodeTap
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [displaySize, setDisplaySize] = useState({ width: 0, height: 0 });
  const dragRef = useRef<{
    startX: number;
    startY: number;
    x: number;
    y: number;
    w: number;
    h: number;
    active: boolean;
  } | null>(null);
  const [selection, setSelection] = useState<{
    x: number;
    y: number;
    w: number;
    h: number;
  } | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) {
      return;
    }
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setDisplaySize({ width, height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const imageLayout = useCallback(() => {
    if (!displaySize.width || !displaySize.height) {
      return { scale: 1, offsetX: 0, offsetY: 0, drawnW: 0, drawnH: 0 };
    }
    const scale = Math.min(
      displaySize.width / imageWidth,
      displaySize.height / imageHeight
    );
    const drawnW = imageWidth * scale;
    const drawnH = imageHeight * scale;
    return {
      scale,
      offsetX: (displaySize.width - drawnW) / 2,
      offsetY: (displaySize.height - drawnH) / 2,
      drawnW,
      drawnH
    };
  }, [displaySize.height, displaySize.width, imageHeight, imageWidth]);

  const pointerToLocal = (clientX: number, clientY: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) {
      return { x: 0, y: 0 };
    }
    return { x: clientX - rect.left, y: clientY - rect.top };
  };

  const onPointerDown = (event: React.PointerEvent) => {
    const pt = pointerToLocal(event.clientX, event.clientY);
    dragRef.current = {
      startX: pt.x,
      startY: pt.y,
      x: pt.x,
      y: pt.y,
      w: 0,
      h: 0,
      active: true
    };
    (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: React.PointerEvent) => {
    if (!dragRef.current?.active) {
      return;
    }
    const pt = pointerToLocal(event.clientX, event.clientY);
    const x = Math.min(dragRef.current.startX, pt.x);
    const y = Math.min(dragRef.current.startY, pt.y);
    const w = Math.abs(pt.x - dragRef.current.startX);
    const h = Math.abs(pt.y - dragRef.current.startY);
    setSelection({ x, y, w, h });
  };

  const onPointerUp = () => {
    dragRef.current = null;
  };

  const retrySelection = () => {
    if (!selection || selection.w < 12 || selection.h < 12) {
      return;
    }
    const norm = displayRectToNormalized(selection, displaySize, {
      width: imageWidth,
      height: imageHeight
    });
    onRetryCrop(norm);
  };

  const layout = imageLayout();

  return (
    <Stack gap='sm'>
      <QuickCountPlacardChecklist
        hasPart={hasPart}
        hasLocation={hasLocation}
        hasOrder={hasOrder}
        hasQty={hasQty}
        optionalOrder
      />
      <Text size='sm' c='dimmed'>
        <Trans>
          Tap a highlighted barcode or drag a box around text to retry reading (
          {focusHint === 'placard' ? t`any field` : focusHint}
          ).
        </Trans>
      </Text>
      <div
        ref={containerRef}
        style={{
          position: 'relative',
          width: '100%',
          aspectRatio: '16 / 9',
          background: 'var(--mantine-color-dark-7)',
          borderRadius: 'var(--mantine-radius-sm)',
          overflow: 'hidden',
          touchAction: 'none'
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <img
          src={imageUrl}
          alt=''
          draggable={false}
          style={{
            position: 'absolute',
            left: layout.offsetX,
            top: layout.offsetY,
            width: layout.drawnW,
            height: layout.drawnH,
            objectFit: 'contain',
            pointerEvents: 'none'
          }}
        />
        {barcodes.map((hit) => {
          if (!hit.bbox) {
            return null;
          }
          const { left, top, right, bottom } = hit.bbox;
          const x = layout.offsetX + left * layout.scale;
          const y = layout.offsetY + top * layout.scale;
          const w = (right - left) * layout.scale;
          const h = (bottom - top) * layout.scale;
          return (
            <button
              key={`${hit.text}-${left}-${top}`}
              type='button'
              aria-label={hit.text}
              onClick={(e) => {
                e.stopPropagation();
                onBarcodeTap(hit);
              }}
              style={{
                position: 'absolute',
                left: x,
                top: y,
                width: w,
                height: h,
                border: '2px solid var(--mantine-color-cyan-5)',
                background: 'rgba(0, 200, 255, 0.15)',
                padding: 0,
                cursor: 'pointer'
              }}
            />
          );
        })}
        {selection && selection.w > 2 && (
          <div
            style={{
              position: 'absolute',
              left: selection.x,
              top: selection.y,
              width: selection.w,
              height: selection.h,
              border: '2px dashed var(--mantine-color-yellow-5)',
              background: 'rgba(255, 220, 0, 0.12)',
              pointerEvents: 'none'
            }}
          />
        )}
      </div>
      <Group>
        <Button
          size='compact-sm'
          loading={busy}
          disabled={!selection || selection.w < 12}
          onClick={retrySelection}
        >
          <Trans>Retry selection</Trans>
        </Button>
        {onRetakePlacard && (
          <Button
            size='compact-sm'
            variant='light'
            loading={busy}
            onClick={onRetakePlacard}
          >
            <Trans>Retake photo</Trans>
          </Button>
        )}
        <Button size='compact-sm' variant='subtle' onClick={onDismiss}>
          <Trans>Next placard</Trans>
        </Button>
      </Group>
    </Stack>
  );
}
