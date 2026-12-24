import { lazy, Suspense, useEffect } from "react"
import { QueryClientProvider } from "@tanstack/react-query"
import { createBrowserRouter, Navigate, RouterProvider, useLocation } from "react-router"

import { Loading } from "@/components/States/States"
import { onUnauthorized } from "@/data/api"
import { useAuth } from "@/data/queries"
import { keys, queryClient } from "@/data/query-client"
import { pages } from "./pages"
import { PageError } from "./PageError"
import { moved, REDIRECTS } from "./redirects"
import { Shell } from "./Shell"
import "./theme"

const Home = lazy(pages.home)
const Screens = lazy(pages.screens)
const Shows = lazy(pages.shows)
const Sources = lazy(pages.sources)
const Power = lazy(pages.power)
const Settings = lazy(pages.settings)
const Advanced = lazy(pages.advanced)
const NotFound = lazy(() => import("@/pages/not-found/NotFound"))
const Login = lazy(() => import("@/pages/login/Login"))

function Moved({ to }: { to: string }) {
  const { search, hash } = useLocation()
  return <Navigate to={moved(to, search, hash)} replace />
}

const router = createBrowserRouter([
  {
    element: <Shell />,
    children: [
      {
        errorElement: <PageError />,
        children: [
          { index: true, element: <Home /> },
          { path: "screens", element: <Screens /> },
          { path: "shows", element: <Shows /> },
          { path: "sources/:id?", element: <Sources /> },
          { path: "power", element: <Power /> },
          { path: "settings", element: <Settings /> },
          { path: "settings/advanced/:tab?", element: <Advanced /> },
          ...Object.entries(REDIRECTS).map(([path, to]) => ({
            path,
            element: <Moved to={to} />,
          })),
          { path: "*", element: <NotFound /> },
        ],
      },
    ],
  },
])

/** The password page, when the Pi asks for a password and this browser has not given it. */
function Gate() {
  const { data: auth, isPending } = useAuth()
  useEffect(() => onUnauthorized(() => void queryClient.invalidateQueries({ queryKey: keys.auth })), [])
  if (isPending) return <Loading />
  if (auth?.required && !auth.authenticated)
    return (
      <Suspense>
        <Login />
      </Suspense>
    )
  return <RouterProvider router={router} />
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <Gate />
    </QueryClientProvider>
  )
}
