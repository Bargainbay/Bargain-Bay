'use client';
import { useEffect } from 'react';
import { clearCart } from '../lib/cart';

// A card buyer keeps their cart while on Clover's page, so backing out loses nothing.
export default function ClearCartOnPaid() {
  useEffect(() => { clearCart(); try { sessionStorage.removeItem('bb_card_retry'); } catch {} }, []);
  return null;
}
