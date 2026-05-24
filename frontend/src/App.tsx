import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { AppProvider } from './context/AppContext'
import BottomNav from './components/layout/BottomNav'
import Dashboard from './pages/Dashboard'
import RoomList from './pages/RoomList'
import RoomDetail from './pages/RoomDetail'
import Stats from './pages/Stats'
import Logs from './pages/Logs'
import Settings from './pages/Settings'

// Root component — wraps the app in global state and defines all client-side routes.
export default function App() {
  return (
    <AppProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/rooms" element={<RoomList />} />
          <Route path="/rooms/:roomId" element={<RoomDetail />} />
          <Route path="/stats" element={<Stats />} />
          <Route path="/logs" element={<Logs />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        <BottomNav />
      </BrowserRouter>
    </AppProvider>
  )
}
