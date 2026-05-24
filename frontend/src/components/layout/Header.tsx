import { Sun, Moon, ArrowLeft } from 'lucide-react'
import { useNavigate, useLocation } from 'react-router-dom'
import { useApp } from '../../context/AppContext'

interface Props {
  title: string
  showBack?: boolean
}

// Sticky top header with an optional back button and a light/dark theme toggle.
export default function Header({ title, showBack }: Props) {
  const { settings, setTheme } = useApp()
  const navigate = useNavigate()
  const location = useLocation()

  const canGoBack = showBack && location.key !== 'default'

  return (
    <header className="sticky top-0 z-40 bg-white/80 dark:bg-gray-900/80 backdrop-blur border-b border-gray-200 dark:border-gray-800">
      <div className="flex items-center gap-3 px-4 h-14 max-w-lg mx-auto">
        {canGoBack && (
          <button
            onClick={() => navigate(-1)}
            className="p-1 -ml-1 rounded-lg text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800"
          >
            <ArrowLeft size={20} />
          </button>
        )}
        <h1 className="flex-1 text-lg font-semibold text-gray-900 dark:text-white">{title}</h1>
        <button
          onClick={() => setTheme(settings.theme === 'dark' ? 'light' : 'dark')}
          className="p-2 rounded-xl bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400"
        >
          {settings.theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
        </button>
      </div>
    </header>
  )
}
