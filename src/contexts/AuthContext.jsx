import React, { createContext, useContext, useState, useEffect, useRef } from 'react'
import { supabase, isSupabaseConfigured } from '../lib/supabase'

const AuthContext = createContext(null)

// ── Usuarios demo (activos solo cuando Supabase NO está configurado) ──────────
const DEMO_USERS = {
  'admin@kiuvo.mx':    { id: 'demo-admin',    email: 'admin@kiuvo.mx',    role: 'admin',  name: 'Admin Demo',    password: 'demo1234' },
  'vendedor@kiuvo.mx': { id: 'demo-vendedor', email: 'vendedor@kiuvo.mx', role: 'seller', name: 'Vendedor Demo', password: 'demo1234' },
}

const AUTH_ERRORS = {
  'Invalid login credentials': 'Correo o contraseña incorrectos.',
  'Email not confirmed': 'Debes confirmar tu correo electrónico antes de ingresar.',
  'Too many requests': 'Demasiados intentos. Espera unos minutos e intenta de nuevo.',
}

function translateError(message) {
  for (const [key, val] of Object.entries(AUTH_ERRORS)) {
    if (message?.includes(key)) return val
  }
  return message ?? 'Error inesperado. Intenta de nuevo.'
}

// Última sesión confirmada. Si al abrir no hay señal para renovarla, la app
// entra con ella; los permisos los sigue decidiendo la base.
const SESION = 'kiuvo_ultima_sesion'
const leerSesion = () => { try { return JSON.parse(localStorage.getItem(SESION)) } catch { return null } }
const hayTokenGuardado = () => {
  try { return Object.keys(localStorage).some(k => /^sb-.*-auth-token$/.test(k)) } catch { return false }
}

export function AuthProvider({ children }) {
  const [user, setUser]       = useState(null)
  const [profile, setProfile] = useState(null)
  const [loading, setLoading] = useState(true)
  const listoRef = useRef(false)
  useEffect(() => { listoRef.current = !loading }, [loading])

  useEffect(() => {
    if (!isSupabaseConfigured) {
      // Modo demo: restaurar sesión guardada en localStorage
      try {
        const saved = localStorage.getItem('kiuvo_demo_user')
        if (saved) {
          const demo = JSON.parse(saved)
          setUser(demo)
          setProfile(demo)
        }
      } catch (_) {}
      setLoading(false)
      return
    }

    // Restore existing session on mount (uses stored refresh token automatically)
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session?.user) {
        setUser(session.user)
        fetchProfile(session.user)
      } else if (!entrarSinSenal()) {
        setLoading(false)
      }
    })

    // React to login, logout, and token refresh events
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (event, session) => {
        if (session?.user) {
          setUser(session.user)
          fetchProfile(session.user)
        } else if (event === 'SIGNED_OUT' || !entrarSinSenal()) {
          if (event === 'SIGNED_OUT') localStorage.removeItem(SESION)
          setUser(null)
          setProfile(null)
          setLoading(false)
        }
      }
    )

    // Sin señal, renovar la sesión puede tardar 30 s: no se hace esperar a nadie
    const espera = setTimeout(() => { if (!listoRef.current) entrarSinSenal() }, 2000)

    return () => { clearTimeout(espera); subscription.unsubscribe() }
  }, [])

  function entrarSinSenal() {
    const s = leerSesion()
    if (!s?.user || !hayTokenGuardado()) return false
    setUser(s.user)
    setProfile(s.profile)
    setLoading(false)
    return true
  }

  async function fetchProfile(authUser) {
    const { data: profileData, error } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', authUser.id)
      .single()

    const guardada = leerSesion()
    if (error && guardada?.user?.id === authUser.id) {
      setProfile(guardada.profile)
      setLoading(false)
      return
    }

    // user_metadata lo puede editar el propio usuario: el rol solo sale de profiles
    const role = profileData?.role || 'seller'

    const perfil = { ...(profileData ?? { id: authUser.id }), role }
    setProfile(perfil)
    if (profileData) {
      try { localStorage.setItem(SESION, JSON.stringify({ user: { id: authUser.id, email: authUser.email }, profile: perfil })) } catch { /* sin espacio */ }
    }
    setLoading(false)
  }

  async function refreshProfile() {
    if (!isSupabaseConfigured) return
    if (user) await fetchProfile(user)
  }

  async function signIn(email, password) {
    if (!isSupabaseConfigured) {
      const demo = DEMO_USERS[email.toLowerCase().trim()]
      if (demo && demo.password === password) {
        localStorage.setItem('kiuvo_demo_user', JSON.stringify(demo))
        setUser(demo)
        setProfile(demo)
        return { error: null }
      }
      return { error: { message: 'Correo o contraseña incorrectos.' } }
    }

    // ── Supabase ──────────────────────────────────────────────────────────────
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    return { error: error ? { message: translateError(error.message) } : null }
  }

  async function signOut() {
    if (!isSupabaseConfigured) {
      localStorage.removeItem('kiuvo_demo_user')
      setUser(null)
      setProfile(null)
      return
    }
    await supabase.auth.signOut()
  }

  return (
    <AuthContext.Provider value={{ user, profile, loading, signIn, signOut, refreshProfile }}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => useContext(AuthContext)
