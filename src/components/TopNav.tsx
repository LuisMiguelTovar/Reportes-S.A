'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import { useArea } from '@/components/AreaProvider';
import NotificationsBell from '@/components/NotificationsBell';
import IndicadorSenal from '@/components/IndicadorSenal';

type ItemMenu = { href: string; label: string; icon: string; soloSA?: boolean };

const ITEMS: ItemMenu[] = [
  {
    href: '/',
    label: 'Dashboard',
    icon: 'M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM14 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zM14 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z',
  },
  { href: '/despacho', label: 'Despacho', icon: 'M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4' },
  {
    href: '/auditoria',
    label: 'Auditoría',
    icon: 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z',
  },
  {
    href: '/nomina',
    label: 'Nómina',
    soloSA: true,
    icon: 'M9 7h6m-6 4h6m-6 4h3m-9 6h12a2 2 0 002-2V7a2 2 0 00-2-2H9a2 2 0 00-2 2v12a2 2 0 002 2z',
  },
  {
    href: '/trazabilidad',
    label: 'Recorridos',
    icon: 'M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7m0 13l6-3m-6 3V7m6 10l5.447 2.724A1 1 0 0021 18.382V7.618a1 1 0 00-.553-.894L15 4m0 13V4m0 0L9 7',
  },
  {
    href: '/notificaciones',
    label: 'Notificaciones',
    icon: 'M11 5.882V19.24a1.76 1.76 0 01-3.417.592l-2.147-6.15M18 13a3 3 0 100-6M5.436 13.683A4.001 4.001 0 017 6h1.832c4.1 0 7.625-1.234 9.168-3v14c-1.543-1.766-5.067-3-9.168-3H7a3.988 3.988 0 01-1.564-.317z',
  },
];

export default function TopNav() {
  const pathname = usePathname();
  const router = useRouter();
  const { user, signOut } = useAuth();
  const { area } = useArea();

  const [menuUsuario, setMenuUsuario] = useState(false);
  const refUsuario = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuUsuario) return;
    const fuera = (e: MouseEvent) => {
      if (refUsuario.current && !refUsuario.current.contains(e.target as Node)) setMenuUsuario(false);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuUsuario(false); };
    document.addEventListener('mousedown', fuera);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', fuera); document.removeEventListener('keydown', esc); };
  }, [menuUsuario]);

  const displayName: string = user?.user_metadata?.full_name || user?.email?.split('@')[0] || 'Usuario';
  const initial = displayName.charAt(0).toUpperCase();

  const handleLogout = async () => {
    await signOut();
    router.replace('/login');
  };

  const items = ITEMS.filter((i) => !i.soloSA || area === 'SA');
  const esActivo = (href: string) => (href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(href + '/'));

  return (
    <header className="relative z-30 shrink-0 text-slate-300 border-b border-white/10 bg-gradient-to-b from-[#111C33] to-[#0B1324]">
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-4 h-16 px-6">
        {/* Marca */}
        <Link
          href="/"
          aria-label="HLGAS, ir al inicio"
          className="flex items-center gap-3 justify-self-start rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-400"
        >
          <img src="/logo.png" alt="" className="w-9 h-9 object-contain rounded-[10px] shadow-[0_0_0_1px_rgba(255,255,255,0.12)]" />
          <div className="leading-none">
            <p className="text-[16px] font-semibold tracking-[0.04em] text-white">HLGAS</p>
            <p className="mt-1 text-[11px] text-slate-400 whitespace-nowrap max-[1100px]:hidden">Gestión Operativa</p>
          </div>
        </Link>

        {/* Navegación principal: control segmentado centrado */}
        <nav aria-label="Principal" className="justify-self-center flex items-center gap-0.5 p-1 rounded-full bg-white/[0.06] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.09)]">
          {items.map((item) => {
            const activo = esActivo(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                title={item.label}
                aria-current={activo ? 'page' : undefined}
                className={`inline-flex items-center gap-2 h-9 px-4 max-[1100px]:px-3 rounded-full text-[13.5px] whitespace-nowrap transition-[background-color,color,box-shadow,transform] duration-150 ease-out active:scale-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-400 ${
                  activo
                    ? 'bg-white text-[#0B1324] font-semibold shadow-[0_1px_2px_rgba(0,0,0,0.25),0_4px_12px_-4px_rgba(0,0,0,0.35)]'
                    : 'text-slate-300 font-medium hover:bg-white/10 hover:text-white'
                }`}
              >
                <svg className={`w-4 h-4 shrink-0 ${activo ? 'text-[#2563EB]' : 'opacity-80'}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.9} d={item.icon} />
                </svg>
                <span className="max-[1100px]:hidden">{item.label}</span>
              </Link>
            );
          })}
        </nav>

        {/* Acciones de la cuenta */}
        <div className="flex items-center gap-2.5 justify-self-end">
          <IndicadorSenal />
          <div className="topnav-campana"><NotificationsBell /></div>
          <div ref={refUsuario} className="relative">
            <button
              type="button"
              onClick={() => setMenuUsuario((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={menuUsuario}
              className="flex items-center gap-2.5 h-10 pl-1 pr-3 rounded-full bg-white/[0.06] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.09)] hover:bg-white/10 transition-colors duration-150 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-400"
            >
              <span className="w-8 h-8 rounded-full bg-gradient-to-br from-[#3B82F6] to-[#1D4ED8] text-white text-[13px] font-semibold flex items-center justify-center shadow-[0_0_0_1px_rgba(255,255,255,0.2)]">{initial}</span>
              <span className="text-left leading-tight max-[1100px]:hidden">
                <span className="block text-[13px] font-medium text-white max-w-[140px] truncate">{displayName}</span>
                <span className="block text-[11px] text-slate-400">Administrador</span>
              </span>
              <svg className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-150 ${menuUsuario ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M19 9l-7 7-7-7" /></svg>
            </button>
            {menuUsuario && (
              <div role="menu" className="menu-pop absolute right-0 top-full mt-2 w-60 rounded-2xl border border-[#E3E9F4] bg-white p-1.5 shadow-xl">
                <div className="px-3 py-2.5 border-b border-[#EEF2F8] mb-1">
                  <p className="text-sm font-semibold text-[#0F2A5C] truncate">{displayName}</p>
                  {user?.email && <p className="text-xs text-slate-500 truncate">{user.email}</p>}
                </div>
                <button
                  type="button"
                  role="menuitem"
                  onClick={handleLogout}
                  className="flex w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-slate-700 hover:bg-slate-100"
                  style={{ minHeight: 44 }}
                >
                  <svg className="w-[18px] h-[18px] text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" /></svg>
                  Cerrar sesión
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
