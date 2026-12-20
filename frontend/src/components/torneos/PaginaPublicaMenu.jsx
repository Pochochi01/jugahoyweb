import { useState, useEffect, useRef } from 'react';
import { ExternalLink, ChevronDown, MessageCircle, Copy, Check } from 'lucide-react';

/**
 * Botón "Página pública" con menú: ver, compartir por WhatsApp y copiar enlace.
 * El enlace es la página pública de solo lectura /torneos/:id (sin login). Se arma con el
 * origen del sitio donde corre la app (o VITE_PUBLIC_URL si se define), nunca con datos de sesión.
 */
export const urlPublicaTorneo = (id) => {
  const base = (import.meta.env.VITE_PUBLIC_URL || window.location.origin).replace(/\/+$/, '');
  return `${base}/torneos/${id}`;
};

export const mensajeWhatsApp = (torneo, url) =>
  `🏆 ¡Seguí nuestro torneo!\n\nTorneo: ${torneo.nombre}\n\nConsultá los partidos, horarios, cruces y resultados desde el siguiente enlace:\n\n${url}`;

export default function PaginaPublicaMenu({ torneo }) {
  const [abierto, setAbierto] = useState(false);
  const [copiado, setCopiado] = useState(false);
  const ref = useRef(null);
  const url = urlPublicaTorneo(torneo.id);
  const disponible = torneo.estado !== 'borrador';   // los borradores no son públicos (backend: 404)

  useEffect(() => {
    if (!abierto) return undefined;
    const cerrar = (e) => { if (!ref.current?.contains(e.target)) setAbierto(false); };
    const esc = (e) => e.key === 'Escape' && setAbierto(false);
    document.addEventListener('pointerdown', cerrar);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', cerrar); document.removeEventListener('keydown', esc); };
  }, [abierto]);

  const copiar = async () => {
    try { await navigator.clipboard.writeText(url); }
    catch {
      // Fallback para navegadores sin Clipboard API (http o webviews)
      const ta = document.createElement('textarea'); ta.value = url; document.body.appendChild(ta); ta.select();
      document.execCommand('copy'); ta.remove();
    }
    setCopiado(true); setTimeout(() => setCopiado(false), 2000);
  };

  // wa.me abre la app en el celular y WhatsApp Web en escritorio
  const wa = `https://wa.me/?text=${encodeURIComponent(mensajeWhatsApp(torneo, url))}`;
  const item = 'w-full flex items-center gap-2 px-3 py-2.5 text-sm text-left hover:bg-muted';

  return (
    <div className="relative" ref={ref}>
      <button type="button" className="btn-outline text-sm flex items-center gap-1" aria-haspopup="menu" aria-expanded={abierto} onClick={() => setAbierto(v => !v)}>
        <ExternalLink className="w-4 h-4" /> Página pública <ChevronDown className="w-3.5 h-3.5" />
      </button>
      {abierto && (
        <div role="menu" className="absolute right-0 z-30 mt-1 w-64 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-background shadow-lg overflow-hidden">
          {!disponible && <p className="px-3 py-2 text-xs text-amber-500">El torneo está en borrador: la página pública se habilita al abrir la inscripción.</p>}
          <a role="menuitem" href={url} target="_blank" rel="noreferrer" className={item} onClick={() => setAbierto(false)}>
            <ExternalLink className="w-4 h-4" /> Ver página pública
          </a>
          <a role="menuitem" href={wa} target="_blank" rel="noreferrer" className={item} onClick={() => setAbierto(false)}>
            <MessageCircle className="w-4 h-4 text-green-500" /> Compartir por WhatsApp
          </a>
          <button role="menuitem" type="button" className={item} onClick={copiar}>
            {copiado ? <Check className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4" />} {copiado ? '¡Enlace copiado!' : 'Copiar enlace'}
          </button>
          <div className="px-3 py-2 text-[11px] text-muted-foreground break-all border-t border-border">{url}</div>
        </div>
      )}
    </div>
  );
}
