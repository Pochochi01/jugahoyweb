import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useEffect } from 'react';
import AOS from 'aos';

import HomePage            from './pages/HomePage';
import LoginPage           from './pages/LoginPage';
import RegisterPage        from './pages/RegisterPage';
import ReservationPage     from './pages/ReservationPage';
import TeachersPage        from './pages/TeachersPage';
import ContactPage         from './pages/ContactPage';
import RegisterComplexPage from './pages/RegisterComplexPage';
import AuthCallbackPage    from './pages/AuthCallbackPage';
import Dashboard          from './pages/dashboard/Dashboard';
import PayPage            from './pages/pay/PayPage';
import AutopagoPage       from './pages/pay/AutopagoPage';
import PlayerPage         from './pages/player/PlayerPage';
import ComplexSlotsPage   from './pages/player/ComplexSlotsPage';
import MyBookingsPage     from './pages/player/MyBookingsPage';
import ReservaResultadoPage from './pages/player/ReservaResultadoPage';
import AdminDashboard     from './pages/admin/AdminDashboard';
import InvitePage         from './pages/InvitePage';
import PrivacyPage        from './pages/PrivacyPage';
import ProtectedRoute     from './components/ProtectedRoute';
import ChatTurnosPage     from './pages/player/ChatTurnosPage';
import MisTurnosWaPage    from './pages/player/MisTurnosWaPage';
import PWABadge           from './components/PWABadge';
import InstallPWA         from './components/pwa/InstallPWA';
import { TorneosListPage, TorneoPublicPage, TorneoTicketPage } from './pages/torneos/TorneoPublicPages';
import { OrganizadorLogin, OrganizadorPanel } from './pages/organizador/OrganizadorPages';
import { ProfesorLogin, ProfesorPanel } from './pages/profesor/ProfesorPages';
import { JugadorLogin, JugadorRegistro, JugadorCambiarClave, JugadorRecuperar, JugadorDashboard, JugadorTorneos, JugadorTorneo, JugadorLigas, JugadorLiga, JugadorResultados, JugadorPosiciones } from './pages/jugador/JugadorPages';
import EscuelaPortalPage from './pages/escuela/EscuelaPortalPage';
import GymSocioPage from './pages/GymSocioPage';
import MercadoPagoCallbackPage from './pages/MercadoPagoCallbackPage';
import ActividadesPage from './pages/ActividadesPage';

// Invitación a instalar la PWA en todo el sitio (el Portal de Jugador y las páginas de pago tienen la suya / no la muestran).
function InvitacionInstalar() {
  const { pathname } = useLocation();
  if (pathname.startsWith('/jugador') || pathname.startsWith('/pay/')) return null;
  return <InstallPWA />;
}

export default function App() {
  useEffect(() => {
    AOS.init({ duration: 700, once: true, easing: 'ease-out-cubic' });
  }, []);

  return (
    <>
    <PWABadge />
    <InvitacionInstalar />
    <Routes>
      {/* Públicas */}
      <Route path="/"                 element={<HomePage />} />
      <Route path="/login"            element={<LoginPage />} />
      <Route path="/registro"         element={<RegisterPage />} />
      <Route path="/reservar"         element={<ReservationPage />} />
      <Route path="/profesores"       element={<TeachersPage />} />
      <Route path="/contacto"         element={<ContactPage />} />
      <Route path="/adherir-complejo" element={<RegisterComplexPage />} />
      <Route path="/politica-privacidad" element={<PrivacyPage />} />
      {/* Callback de Google OAuth — lee el token del hash y redirige */}
      <Route path="/auth/callback"    element={<AuthCallbackPage />} />
      {/* Link de invitación a cancha — público */}
      <Route path="/invite/:token"    element={<InvitePage />} />

      {/* Retorno de MercadoPago (públicas: MP redirige acá) */}
      <Route path="/reserva/exito"     element={<ReservaResultadoPage variant="exito" />} />
      <Route path="/reserva/error"     element={<ReservaResultadoPage variant="error" />} />
      <Route path="/reserva/pendiente" element={<ReservaResultadoPage variant="pendiente" />} />

      {/* Torneos de pádel — públicas */}
      <Route path="/torneos"                element={<TorneosListPage />} />
      <Route path="/torneos/ticket/:codigo" element={<TorneoTicketPage />} />
      <Route path="/torneos/:id"            element={<TorneoPublicPage />} />
      <Route path="/torneos/:id/pago"       element={<TorneoPublicPage />} />
      {/* Organizadores de torneos (login propio) */}
      <Route path="/organizador/login"      element={<OrganizadorLogin />} />
      <Route path="/organizador"            element={<OrganizadorPanel />} />

      {/* Vuelta del OAuth de MercadoPago (PKCE): canjea el código con el verifier del navegador */}
      <Route path="/mercadopago/callback" element={
        <ProtectedRoute roles={['general_admin', 'complex_admin']}><MercadoPagoCallbackPage /></ProtectedRoute>
      } />

      {/* Escuela de fútbol: portal del alumno / padre (link personal, sin login) */}
      <Route path="/escuela/alumno/:token" element={<EscuelaPortalPage />} />
      <Route path="/gym/socio/:token" element={<GymSocioPage />} />
      <Route path="/complejo/:id/actividades" element={<ActividadesPage />} />

      {/* Portal de Jugador de torneos (login por DNI, solo lectura) */}
      <Route path="/jugador"                element={<Navigate to="/jugador/dashboard" replace />} />
      <Route path="/jugador/login"          element={<JugadorLogin />} />
      <Route path="/jugador/registro"       element={<JugadorRegistro />} />
      <Route path="/jugador/cambiar-clave"  element={<JugadorCambiarClave />} />
      <Route path="/jugador/recuperar"      element={<JugadorRecuperar />} />
      <Route path="/jugador/dashboard"      element={<JugadorDashboard />} />
      <Route path="/jugador/torneos"        element={<JugadorTorneos />} />
      <Route path="/jugador/torneo/:id"     element={<JugadorTorneo />} />
      <Route path="/jugador/ligas"          element={<JugadorLigas />} />
      <Route path="/jugador/liga/:id"       element={<JugadorLiga />} />
      <Route path="/jugador/resultados"     element={<JugadorResultados />} />
      <Route path="/jugador/posiciones"     element={<JugadorPosiciones />} />
      {/* Profesores de pádel (login por DNI) */}
      <Route path="/profesor/login"         element={<ProfesorLogin />} />
      <Route path="/profesor"               element={<ProfesorPanel />} />

      {/* Player — requiere login */}
      <Route path="/canchas" element={
        <ProtectedRoute><PlayerPage /></ProtectedRoute>
      } />
      <Route path="/canchas/:id" element={
        <ProtectedRoute><ComplexSlotsPage /></ProtectedRoute>
      } />
      {/* Turnos por WhatsApp Web: chat con el chatbot del complejo (pide login y vuelve acá) */}
      <Route path="/chat-turnos/:complexId" element={<ChatTurnosPage />} />
      {/* "4. Ver mis turnos" del chatbot: turnos del número de WhatsApp en el complejo (enlace firmado) */}
      <Route path="/mis-turnos/:complexId" element={<MisTurnosWaPage />} />
      <Route path="/mis-turnos" element={
        <ProtectedRoute><MyBookingsPage /></ProtectedRoute>
      } />

      {/* Dashboard — admins y colaboradores */}
      {/* Admin general — panel de suscripciones */}
      <Route path="/admin" element={
        <ProtectedRoute roles={['general_admin']}>
          <AdminDashboard />
        </ProtectedRoute>
      } />

      {/* Jugahoy Pay: página pública de pago (QR / link), kiosco y portería */}
      <Route path="/pay/:token"             element={<PayPage />} />
      <Route path="/autopago"               element={<AutopagoPage />} />
      <Route path="/admin/porteria/venta"   element={<Navigate to="/dashboard?tab=pay&vista=porteria" replace />} />

      <Route path="/dashboard/*" element={
        <ProtectedRoute roles={['general_admin', 'complex_admin', 'collaborator']}>
          <Dashboard />
        </ProtectedRoute>
      } />

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </>
  );
}
