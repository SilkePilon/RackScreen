import { lazy, useEffect } from "react"
import { QueryClientProvider } from "@tanstack/react-query"
import { createBrowserRouter, Navigate, RouterProvider } from "react-router"

import { onUnauthorized } from "@/data/api"
import { useAuth } from "@/data/queries"
import { keys, queryClient } from "@/data/query-client"
import { REDIRECTS } from "./redirects"
import { Shell } from "./Shell"
import "./theme"

const Home = lazy(() => import("@/pages/home/Home"))
const Screens = lazy(() => import("@/pages/screens/Screens"))
const Shows = lazy(() => import("@/pages/shows/Shows"))
const Sources = lazy(() => import("@/pages/sources/Sources"))
const Power = lazy(() => import("@/pages/power/Power"))
const Settings = lazy(() => import("@/pages/settings/Settings"))
const Advanced = lazy(() => import("@/pages/advanced/Advanced"))
const NotFound = lazy(() => import("@/pages/not-found/NotFound"))
const Login = lazy(() => import("@/pages/login/Login"))

const router = createBrowserRouter([
  {
    element: <Shell />,
    children: [
      { index: true, element: <Home /> },
      { path: "screens", element: <Screens /> },
      { path: "shows", element: <Shows /> },
      { path: "sources/:id?", element: <Sources /> },
      { path: "power", element: <Power /> },
      { path: "settings", element: <Settings /> },
      { path: "settings/advanced/:tab?", element: <Advanced /> },
      ...Object.entries(REDIRECTS).map(([path, to]) => ({ path, element: <Navigate to={to} replace /> })),
      { path: "*", element: <NotFound /> },
    ],
  },
])

/** The password page, when the Pi asks for a password and this browser has not given it. */
function Gate() {
  const { data: auth, isPending } = useAuth()
  useEffect(() => onUnauthorized(() => void queryClient.invalidateQueries({ queryKey: keys.auth })), [])
  if (isPending) return null
  if (auth?.required && !auth.authenticated) return <Login />
  return <RouterProvider router={router} />
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <Gate />
    </QueryClientProvider>
  )
}
