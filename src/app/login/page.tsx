'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import './login.css';

export default function LoginPage() {
  const router = useRouter();
  const { session, isLoading: authLoading } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  // If already authenticated, redirect to dashboard
  useEffect(() => {
    if (!authLoading && session) {
      router.replace('/');
    }
  }, [session, authLoading, router]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!email || !password) {
      setError('Por favor completa todos los campos');
      return;
    }

    setIsLoading(true);
    setError(null);

    try {
      const { error: authError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password: password.trim(),
      });

      if (authError) throw authError;

      router.replace('/');
    } catch {
      setError('Email o contraseña incorrectos');
    } finally {
      setIsLoading(false);
    }
  };

  // Show loading screen while checking auth state
  if (authLoading) {
    return (
      <div className="login-loading-screen">
        <div className="login-loading-spinner-lg" />
        <p className="login-loading-text">Verificando sesión…</p>
      </div>
    );
  }

  // If already logged in, show nothing while redirecting
  if (session) {
    return (
      <div className="login-loading-screen">
        <div className="login-loading-spinner-lg" />
        <p className="login-loading-text">Redirigiendo…</p>
      </div>
    );
  }

  return (
    <div className="login-wrapper">
      {/* ── Panel de marca ── */}
      <aside className="login-brand">
        <div className="login-ring login-ring-1" aria-hidden="true" />
        <div className="login-ring login-ring-2" aria-hidden="true" />
        <div className="login-ring login-ring-3" aria-hidden="true" />
        <span />
        <div className="login-brand-center">
          <div className="login-icon">
            <svg aria-hidden="true" width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
              <path d="M14 3v5h5" />
              <path d="M9 13h6M9 17h6" />
            </svg>
          </div>
          <h1 className="login-title">HLGAS SAS</h1>
          <p className="login-subtitle">Gestión de órdenes de campo</p>
        </div>
        <p className="login-footer">© {new Date().getFullYear()} HLGAS — Todos los derechos reservados</p>
      </aside>

      {/* ── Formulario ── */}
      <main className="login-panel">
        <div className="login-card">
          <h2 className="login-section-title">Iniciar sesión</h2>
          <p className="login-section-subtitle">Ingresa tus credenciales para continuar.</p>

          {error && (
            <div className="login-error" role="alert">
              <svg className="login-error-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="10" />
                <line x1="15" y1="9" x2="9" y2="15" />
                <line x1="9" y1="9" x2="15" y2="15" />
              </svg>
              <span>{error}</span>
            </div>
          )}
          {aviso && !error && (
            <div className="login-aviso" role="status">
              <span>{aviso}</span>
            </div>
          )}

          <form onSubmit={handleLogin} autoComplete="off">
            <label htmlFor="login-email" className="login-label">Correo electrónico</label>
            <div className="login-input-group">
              <svg className="login-input-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="5" width="18" height="14" rx="2" />
                <path d="M3 7l9 6 9-6" />
              </svg>
              <input
                id="login-email"
                className="login-input"
                type="email"
                placeholder="nombre@hlgas.com"
                value={email}
                onChange={(e) => { setEmail(e.target.value); setError(null); setAviso(null); }}
                disabled={isLoading}
                autoComplete="email"
              />
            </div>

            <label htmlFor="login-password" className="login-label">Contraseña</label>
            <div className="login-input-group">
              <svg className="login-input-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="4" y="11" width="16" height="10" rx="2" />
                <path d="M8 11V8a4 4 0 0 1 8 0v3" />
              </svg>
              <input
                id="login-password"
                className="login-input"
                type={showPassword ? 'text' : 'password'}
                placeholder="Tu contraseña"
                value={password}
                onChange={(e) => { setPassword(e.target.value); setError(null); setAviso(null); }}
                disabled={isLoading}
                autoComplete="current-password"
                style={{ paddingRight: 52 }}
              />
              <button
                type="button"
                className="login-toggle-password"
                onClick={() => setShowPassword(!showPassword)}
                aria-label={showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}
              >
                {showPassword ? (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" width="20" height="20" aria-hidden="true">
                    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                    <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                    <line x1="1" y1="1" x2="23" y2="23" />
                    <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" width="20" height="20" aria-hidden="true">
                    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                )}
              </button>
            </div>

            <button id="login-submit" type="submit" className="login-btn" disabled={isLoading}>
              {isLoading ? (
                <div className="login-spinner" />
              ) : (
                <>
                  <span>Ingresar</span>
                  <svg className="login-btn-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M5 12h14M13 6l6 6-6 6" />
                  </svg>
                </>
              )}
            </button>

            <button
              type="button"
              className="login-forgot"
              onClick={() => { setError(null); setAviso('Para restablecer tu contraseña, comunícate con el administrador del sistema.'); }}
            >
              ¿Olvidaste tu contraseña?
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}
