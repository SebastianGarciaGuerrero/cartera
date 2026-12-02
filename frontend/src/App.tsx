import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { ProveedorAuth } from './auth'
import Layout from './componentes/Layout'
import Login from './paginas/Login'
import { Recuperar, Restablecer } from './paginas/Recuperar'
import Cobranzas from './paginas/Cobranzas'
import CobranzaDetalle from './paginas/CobranzaDetalle'
import Deudores from './paginas/Deudores'
import Informes from './paginas/Informes'
import Equipo from './paginas/Equipo'
import EquipoUsuario from './paginas/EquipoUsuario'
import Usuarios from './paginas/Usuarios'
import NuevaCobranzaPagina from './paginas/NuevaCobranzaPagina'
import Abonos from './paginas/Abonos'
import Acuerdos from './paginas/Acuerdos'
import CargaMasiva from './paginas/CargaMasiva'
import MiEmpresa from './paginas/MiEmpresa'
import MiCuenta from './paginas/MiCuenta'
import Configuracion from './paginas/Configuracion'
import Agenda from './paginas/Agenda'
import Calculadora from './paginas/Calculadora'
import Clientes from './paginas/Clientes'
import PanelIndicadores from './paginas/Panel'
import Seguimiento from './paginas/Seguimiento'
import PortalLayout from './componentes/PortalLayout'
import { PortalAcuerdos, PortalCartera, PortalFicha, PortalInformes, PortalResumen } from './paginas/Portal'
import EstadoDeudor from './paginas/EstadoDeudor'
import Judicial from './paginas/Judicial'
import Causa from './paginas/Causa'
import Gastos from './paginas/Gastos'
import Inicio from './paginas/Inicio'
import ConPermiso from './componentes/ConPermiso'

export default function App() {
  return (
    <ProveedorAuth>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/recuperar" element={<Recuperar />} />
          <Route path="/restablecer" element={<Restablecer />} />
          <Route path="/estado" element={<EstadoDeudor />} />
          <Route element={<Layout />}>
            <Route path="/" element={<Navigate to="/inicio" replace />} />
            <Route path="/inicio" element={<Inicio />} />
            <Route path="/agenda" element={<Agenda />} />
            <Route path="/seguimiento" element={<Seguimiento />} />
            <Route path="/calculadora" element={<Calculadora />} />
            <Route path="/clientes" element={<Clientes />} />
            <Route path="/panel" element={<PanelIndicadores />} />
            <Route path="/cobranzas" element={<Cobranzas />} />
            <Route path="/cobranzas/nueva" element={<ConPermiso permiso="cobranzas_crear"><NuevaCobranzaPagina /></ConPermiso>} />
            <Route path="/cobranzas/:id" element={<CobranzaDetalle />} />
            <Route path="/judicial" element={<Judicial />} />
            <Route path="/judicial/causas/:id" element={<Causa />} />
            <Route path="/gastos" element={<ConPermiso permiso="ver_totales"><Gastos /></ConPermiso>} />
            <Route path="/abonos" element={<Abonos />} />
            <Route path="/acuerdos" element={<Acuerdos />} />
            <Route path="/carga-masiva" element={<ConPermiso permiso={['carga_masiva', 'gestiones_masivas']}><CargaMasiva /></ConPermiso>} />
            <Route path="/deudores" element={<Deudores />} />
            <Route path="/informes" element={<ConPermiso permiso={['ver_totales', 'informes_clientes']}><Informes /></ConPermiso>} />
            <Route path="/equipo" element={<Equipo />} />
            <Route path="/equipo/:id" element={<EquipoUsuario />} />
            <Route path="/usuarios" element={<Usuarios />} />
            <Route path="/mi-empresa" element={<MiEmpresa />} />
            <Route path="/configuracion" element={<Configuracion />} />
            <Route path="/mi-cuenta" element={<MiCuenta />} />
          </Route>
          <Route element={<PortalLayout />}>
            <Route path="/portal" element={<PortalResumen />} />
            <Route path="/portal/acuerdos" element={<PortalAcuerdos />} />
            <Route path="/portal/cartera" element={<PortalCartera />} />
            <Route path="/portal/cartera/:id" element={<PortalFicha />} />
            <Route path="/portal/informes" element={<PortalInformes />} />
            <Route path="/portal/mi-cuenta" element={<MiCuenta />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </ProveedorAuth>
  )
}
