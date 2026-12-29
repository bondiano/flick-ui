module Main exposing (main)

import Browser
import Html exposing (Html, button, div, text)
import Html.Events exposing (onClick)
import Html.Keyed
import Html.Lazy


type alias Row =
    { id : Int, label : String, selected : Bool }


type Msg
    = Create
    | Update
    | Swap
    | Clear
    | Toggle Int


newRow : Int -> Row
newRow id =
    { id = id, label = "Row " ++ String.fromInt id, selected = False }


update : Msg -> List Row -> List Row
update msg rows =
    case msg of
        Create ->
            List.map newRow (List.range 1 1000)

        Update ->
            List.indexedMap
                (\i row ->
                    if modBy 10 i == 0 then
                        { row | label = row.label ++ " !" }

                    else
                        row
                )
                rows

        Swap ->
            case ( List.drop 1 rows, List.drop 998 rows ) of
                ( a :: _, b :: _ ) ->
                    List.indexedMap
                        (\i row ->
                            case i of
                                1 ->
                                    b

                                998 ->
                                    a

                                _ ->
                                    row
                        )
                        rows

                _ ->
                    rows

        Clear ->
            []

        Toggle id ->
            List.map
                (\row ->
                    if row.id == id then
                        { row | selected = not row.selected }

                    else
                        row
                )
                rows


rowButton : Row -> Html Msg
rowButton row =
    button [ onClick (Toggle row.id) ]
        [ text
            (if row.selected then
                row.label ++ " *"

             else
                row.label
            )
        ]


keyedRow : Row -> ( String, Html Msg )
keyedRow row =
    ( String.fromInt row.id, Html.Lazy.lazy rowButton row )


view : List Row -> Html Msg
view rows =
    div []
        [ button [ onClick Create ] [ text "Create" ]
        , button [ onClick Update ] [ text "Update" ]
        , button [ onClick Swap ] [ text "Swap" ]
        , button [ onClick Clear ] [ text "Clear" ]
        , Html.Keyed.node "div" [] (List.map keyedRow rows)
        ]


main : Program () (List Row) Msg
main =
    Browser.sandbox { init = [], update = update, view = view }
